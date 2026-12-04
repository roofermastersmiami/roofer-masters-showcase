import { createHash } from "node:crypto";

export async function buildExpectedMigrationLedger(journal, readMigration) {
  if (!Array.isArray(journal?.entries) || journal.entries.length === 0) {
    throw new Error("Migration journal must contain at least one entry.");
  }
  return Promise.all(journal.entries.map(async (entry, index) => {
    if (entry.idx !== index || typeof entry.tag !== "string" || !Number.isFinite(entry.when)) {
      throw new Error(`Migration journal entry ${index} is malformed or out of order.`);
    }
    const source = await readMigration(entry);
    return {
      hash: createHash("sha256").update(source).digest("hex"),
      createdAt: entry.when,
    };
  }));
}

export function migrationLedgerMatches(actual, expected) {
  return Array.isArray(actual)
    && Array.isArray(expected)
    && actual.length === expected.length
    && expected.every((entry, index) =>
      actual[index]?.hash === entry.hash
      && Number(actual[index]?.created_at) === entry.createdAt
    );
}
