// tenant-audit: reviewed — pure delete rules; every database call is injected by
// record-delete.functions.ts, which proves company membership before any privileged write.

/** Roles that may delete a property (same roles that may edit one). */
export const PROPERTY_DELETE_ROLES = ["owner", "admin", "office", "sales"] as const;
/** Roles that may delete a lead (matches the leads delete policy). */
export const LEAD_DELETE_ROLES = ["owner", "admin"] as const;

export type LinkedCounts = Record<string, number>;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Sentence naming what still points at the record, or null when nothing does. */
export function describeBlockers(kind: "lead" | "property", counts: LinkedCounts): string | null {
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([noun, count]) => plural(count, noun));
  if (!parts.length) return null;
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `This ${kind} still has ${list}. Remove or reassign those first — nothing was deleted.`;
}

export type PropertyDeleteDeps = {
  /** Read through the caller's own access, so another company's property is not found. */
  getProperty: (id: string) => Promise<{ id: string; company_id: string } | null>;
  getRole: (userId: string, companyId: string) => Promise<string | null>;
  countLinked: (id: string, companyId: string) => Promise<LinkedCounts>;
  deleteProperty: (id: string, companyId: string) => Promise<boolean>;
};

export async function deletePropertySafely(deps: PropertyDeleteDeps, userId: string, id: string) {
  const property = await deps.getProperty(id);
  if (!property) throw new Error("Property unavailable");
  const role = await deps.getRole(userId, property.company_id);
  if (!role || !(PROPERTY_DELETE_ROLES as readonly string[]).includes(role))
    throw new Error("You do not have permission to delete this property");
  const blocked = describeBlockers("property", await deps.countLinked(id, property.company_id));
  if (blocked) throw new Error(blocked);
  if (!(await deps.deleteProperty(id, property.company_id)))
    throw new Error("Could not delete this property");
  return { id };
}

export type LeadDeleteDeps = {
  getLead: (id: string) => Promise<{ id: string; company_id: string } | null>;
  getRole: (userId: string, companyId: string) => Promise<string | null>;
  countLinked: (id: string) => Promise<LinkedCounts>;
  deleteLead: (id: string) => Promise<boolean>;
};

export async function deleteLeadSafely(deps: LeadDeleteDeps, userId: string, id: string) {
  const lead = await deps.getLead(id);
  if (!lead) throw new Error("Lead unavailable");
  const role = await deps.getRole(userId, lead.company_id);
  if (!role || !(LEAD_DELETE_ROLES as readonly string[]).includes(role))
    throw new Error("Only a company owner or admin can delete a lead");
  const blocked = describeBlockers("lead", await deps.countLinked(id));
  if (blocked) throw new Error(blocked);
  if (!(await deps.deleteLead(id))) throw new Error("Could not delete this lead");
  return { id };
}
