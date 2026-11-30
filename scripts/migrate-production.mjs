import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import postgres from "postgres";

const databaseUrl = process.env.LOVABLE_DB_MIGRATION_URL;
if (!databaseUrl) {
  throw new Error("Set LOVABLE_DB_MIGRATION_URL to the intended production database.");
}

const journal = JSON.parse(
  readFileSync(resolve("drizzle/migrations/meta/_journal.json"), "utf8"),
);
const latest = journal.entries.at(-1);
if (!latest || latest.tag !== "0068_permit_notifications") {
  throw new Error("Production baseline checkpoint changed. Review the migration strategy before migrating.");
}
const expectedHash = createHash("sha256")
  .update(readFileSync(resolve("drizzle/migrations", `${latest.tag}.sql`)))
  .digest("hex");

const db = postgres(databaseUrl, { max: 1, prepare: false });
try {
  const rows = await db`
    SELECT hash, created_at::text AS created_at
    FROM drizzle.__drizzle_migrations_production
    ORDER BY id
  `;
  if (
    rows.length !== 1
    || rows[0].hash !== expectedHash
    || String(rows[0].created_at) !== String(latest.when)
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
