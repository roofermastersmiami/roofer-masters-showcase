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
const triggerAclEntry = journal.entries.find(
  (entry) => entry.tag === "0069_revoke_trigger_function_execute",
);
if (!triggerAclEntry || triggerAclEntry.idx !== 69) {
  throw new Error(
    "The reviewed 0069 trigger-function ACL migration is missing. Refusing production migration.",
  );
}
const triggerAclHash = createHash("sha256")
  .update(readFileSync(resolve("drizzle/migrations", `${triggerAclEntry.tag}.sql`)))
  .digest("hex");
const triggerAclTimestamp = Number(triggerAclEntry.when);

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

// Verify the latest security migration after Drizzle finishes. The 0068
// checkpoint is the intentional baseline; 0069 must be applied or already
// present before this runner reports success.
const verifyDb = postgres(databaseUrl, { max: 1, prepare: false });
try {
  const [securityCheckpoint] = await verifyDb`
    SELECT count(*) FILTER (
      WHERE hash = ${triggerAclHash} AND created_at = ${triggerAclTimestamp}
    )::int AS trigger_acl_rows
    FROM drizzle.__drizzle_migrations_production
  `;
  if (Number(securityCheckpoint?.trigger_acl_rows) !== 1) {
    throw new Error(
      "Production migration runner finished, but the exact 0069 trigger-function ACL checkpoint is missing or duplicated.",
    );
  }
} finally {
  await verifyDb.end({ timeout: 5 });
}
