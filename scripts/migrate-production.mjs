import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import postgres from "postgres";

const databaseUrl = process.env.LOVABLE_DB_MIGRATION_URL;
if (!databaseUrl) {
  throw new Error("Set LOVABLE_DB_MIGRATION_URL to the intended production database.");
}

const journal = JSON.parse(readFileSync(resolve("drizzle/migrations/meta/_journal.json"), "utf8"));
const baselineEntry = journal.entries.find((entry) => entry.tag === "0068_permit_notifications");
if (!baselineEntry || baselineEntry.idx !== 68) {
  throw new Error(
    "The reviewed 0068 production baseline is missing. Review the migration strategy before migrating.",
  );
}
const expectedHash = createHash("sha256")
  .update(readFileSync(resolve("drizzle/migrations", `${baselineEntry.tag}.sql`)))
  .digest("hex");
const expectedTimestamp = Number(baselineEntry.when);

const db = postgres(databaseUrl, { max: 1, prepare: false });
try {
  const [checkpoint] = await db`
    SELECT
      count(*) FILTER (WHERE hash = ${expectedHash} AND created_at = ${expectedTimestamp})::int AS baseline_rows,
      max(created_at)::text AS latest_created_at
    FROM drizzle.__drizzle_migrations_production
  `;
  if (
    Number(checkpoint?.baseline_rows) !== 1 ||
    BigInt(checkpoint?.latest_created_at ?? "0") < BigInt(expectedTimestamp)
  ) {
    throw new Error(
      "Production baseline checkpoint is missing or does not match migration 0068. Run the reviewed baseline procedure first.",
    );
  }
} finally {
  await db.end({ timeout: 5 });
}

const command = process.platform === "win32" ? "npx.cmd" : "npx";
const result = spawnSync(
  command,
  ["drizzle-kit", "migrate", "--config=drizzle.production.config.ts"],
  { stdio: "inherit", env: process.env },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
