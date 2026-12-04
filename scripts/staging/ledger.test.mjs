import { expect, it } from "vitest";
import { buildExpectedMigrationLedger, migrationLedgerMatches } from "./ledger.mjs";

const journal = {
  entries: [
    { idx: 0, tag: "0000_initial", when: 1000 },
    { idx: 1, tag: "0001_tenants", when: 2000 },
  ],
};
const readMigration = async entry => `-- ${entry.tag}\nSELECT ${entry.idx};`;

it("builds SHA-256 hashes and journal timestamps in migration order", async () => {
  const expected = await buildExpectedMigrationLedger(journal, readMigration);
  expect(expected).toHaveLength(2);
  expect(expected[0].createdAt).toBe(1000);
  expect(expected[1].createdAt).toBe(2000);
  expect(expected[0].hash).toMatch(/^[a-f0-9]{64}$/);
  expect(expected[0].hash).not.toBe(expected[1].hash);
});

it("rejects missing, reordered, altered, or timestamp-mismatched migration ledgers", async () => {
  const expected = await buildExpectedMigrationLedger(journal, readMigration);
  const actual = expected.map(entry => ({ hash: entry.hash, created_at: String(entry.createdAt) }));
  expect(migrationLedgerMatches(actual, expected)).toBe(true);
  expect(migrationLedgerMatches(actual.slice(0, 1), expected)).toBe(false);
  expect(migrationLedgerMatches([...actual].reverse(), expected)).toBe(false);
  expect(migrationLedgerMatches([{ ...actual[0], hash: "0".repeat(64) }, actual[1]], expected)).toBe(false);
  expect(migrationLedgerMatches([{ ...actual[0], created_at: "999" }, actual[1]], expected)).toBe(false);
});

it("rejects malformed or out-of-order migration journals", async () => {
  await expect(buildExpectedMigrationLedger({ entries: [{ idx: 1, tag: "0001_bad", when: 1 }] }, readMigration))
    .rejects.toThrow(/malformed or out of order/i);
});
