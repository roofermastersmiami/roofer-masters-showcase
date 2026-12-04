import { describe, expect, it } from "vitest";
import {
  deleteLeadSafely,
  deletePropertySafely,
  describeBlockers,
  type LeadDeleteDeps,
  type PropertyDeleteDeps,
} from "@/lib/record-delete.server";

function propertyDeps(overrides: Partial<PropertyDeleteDeps> = {}) {
  const deleted: Array<[string, string]> = [];
  const deps: PropertyDeleteDeps = {
    getProperty: async (id) => ({ id, company_id: "company-1" }),
    getRole: async () => "office",
    countLinked: async () => ({ "roof report": 0, project: 0, invoice: 0 }),
    deleteProperty: async (id, companyId) => {
      deleted.push([id, companyId]);
      return true;
    },
    ...overrides,
  };
  return { deps, deleted };
}

function leadDeps(overrides: Partial<LeadDeleteDeps> = {}) {
  const deleted: string[] = [];
  const deps: LeadDeleteDeps = {
    getLead: async (id) => ({ id, company_id: "company-1" }),
    getRole: async () => "owner",
    countLinked: async () => ({ project: 0, proposal: 0, estimate: 0, invoice: 0 }),
    deleteLead: async (id) => {
      deleted.push(id);
      return true;
    },
    ...overrides,
  };
  return { deps, deleted };
}

describe("property delete", () => {
  it("deletes an unlinked property, scoped to its own company", async () => {
    const { deps, deleted } = propertyDeps();
    await expect(deletePropertySafely(deps, "user-1", "prop-1")).resolves.toEqual({ id: "prop-1" });
    expect(deleted).toEqual([["prop-1", "company-1"]]);
  });

  it("refuses a property the signed-in user cannot see (another company)", async () => {
    const { deps, deleted } = propertyDeps({ getProperty: async () => null });
    await expect(deletePropertySafely(deps, "user-1", "prop-1")).rejects.toThrow(/unavailable/);
    expect(deleted).toEqual([]);
  });

  it.each(["crew", "accounting", "production_manager", null])("refuses role %s", async (role) => {
    const { deps, deleted } = propertyDeps({ getRole: async () => role });
    await expect(deletePropertySafely(deps, "user-1", "prop-1")).rejects.toThrow(/permission/);
    expect(deleted).toEqual([]);
  });

  it("keeps a property that still has roof reports, projects or invoices", async () => {
    const { deps, deleted } = propertyDeps({
      countLinked: async () => ({ "roof report": 2, project: 1, invoice: 0 }),
    });
    await expect(deletePropertySafely(deps, "user-1", "prop-1")).rejects.toThrow(
      "This property still has 2 roof reports and 1 project. Remove or reassign those first — nothing was deleted.",
    );
    expect(deleted).toEqual([]);
  });
});

describe("lead delete", () => {
  it("lets an owner delete a lead with nothing linked", async () => {
    const { deps, deleted } = leadDeps();
    await deleteLeadSafely(deps, "user-1", "lead-1");
    expect(deleted).toEqual(["lead-1"]);
  });

  it.each(["office", "sales", "crew", null])("refuses role %s", async (role) => {
    const { deps, deleted } = leadDeps({ getRole: async () => role });
    await expect(deleteLeadSafely(deps, "user-1", "lead-1")).rejects.toThrow(/owner or admin/);
    expect(deleted).toEqual([]);
  });

  it("never deletes a lead that has an invoice, proposal, estimate or project", async () => {
    for (const noun of ["invoice", "proposal", "estimate", "project"]) {
      const { deps, deleted } = leadDeps({ countLinked: async () => ({ [noun]: 1 }) });
      await expect(deleteLeadSafely(deps, "user-1", "lead-1")).rejects.toThrow(
        `This lead still has 1 ${noun}.`,
      );
      expect(deleted).toEqual([]);
    }
  });

  it("reports a delete the database refused", async () => {
    const { deps } = leadDeps({ deleteLead: async () => false });
    await expect(deleteLeadSafely(deps, "user-1", "lead-1")).rejects.toThrow(/Could not delete/);
  });
});

describe("blocker wording", () => {
  it("is null when nothing is linked", () => {
    expect(describeBlockers("lead", { invoice: 0 })).toBeNull();
  });
});
