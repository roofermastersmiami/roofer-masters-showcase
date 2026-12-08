// tenant-audit: reviewed — the Drawing Samples core (migration
// 0118). Every function receives the service-role client from
// drawing-samples.functions.ts and a caller user id that came from
// the authenticated session — never from input. The caller's company
// is resolved from their own membership; the property (and the
// report, when one is named) must belong to that company, verified
// server-side before any read or write. Samples are a separate
// artifact: nothing here writes to roof_drawings or
// roof_report_orders, so a sample can never overwrite the measured
// sketch or an owner hand-edited revision.
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveCompanyContext } from "./company-context";
import {
  parseDrawingSampleStrokes,
  type DrawingSample,
  type DrawingSampleSaveInput,
} from "./drawing-samples";

/** Roles that may save/delete samples — the same set that may save
 * drawing revisions (saveRoofDrawing). */
export const SAMPLE_WRITE_ROLES = ["owner", "admin", "office", "sales", "production_manager"];

const SAMPLE_COLUMNS = "id,name,strokes,created_at" as const;

type Caller = { companyId: string; role: string };

async function resolveCaller(admin: SupabaseClient, userId: string): Promise<Caller> {
  const { data, error } = await admin
    .from("crm_company_memberships")
    .select("company_id, user_id, role")
    .eq("user_id", userId);
  if (error) throw new Error("Could not verify your company membership");
  const resolved = resolveCompanyContext(userId, data ?? []);
  if (!resolved.ok) throw new Error("Could not resolve your company");
  return { companyId: resolved.companyId, role: resolved.role };
}

function requireWriteRole(caller: Caller) {
  if (!SAMPLE_WRITE_ROLES.includes(caller.role))
    throw new Error("Your company role does not have permission to save drawing samples.");
}

/** The property must belong to the caller's company. */
async function requireCompanyProperty(
  admin: SupabaseClient,
  companyId: string,
  propertyId: string,
): Promise<void> {
  const { data, error } = await admin
    .from("crm_properties")
    .select("id, company_id")
    .eq("id", propertyId)
    .maybeSingle();
  if (error) throw new Error("Could not load the property for this sample");
  if (!data || data.company_id !== companyId)
    throw new Error("That property does not belong to your company.");
}

type SampleRow = {
  id: string;
  name: string;
  strokes: unknown;
  created_at: string;
};

function toDrawingSample(row: SampleRow): DrawingSample {
  return {
    id: row.id,
    name: row.name,
    strokes: parseDrawingSampleStrokes(row.strokes),
    createdAt: row.created_at,
  };
}

/** Every sample saved for one measurement (report order), newest
 * first. The report must sit on a property of the caller's company. */
export async function listDrawingSamples(
  admin: SupabaseClient,
  userId: string,
  reportOrderId: string,
): Promise<DrawingSample[]> {
  const caller = await resolveCaller(admin, userId);
  const { data: report, error: reportError } = await admin
    .from("roof_report_orders")
    .select("id, property_id")
    .eq("id", reportOrderId)
    .maybeSingle();
  if (reportError) throw new Error("Could not load the measurement for these samples");
  if (!report) throw new Error("That measurement does not exist.");
  await requireCompanyProperty(admin, caller.companyId, report.property_id as string);
  const { data, error } = await admin
    .from("crm_drawing_samples")
    .select(SAMPLE_COLUMNS)
    .eq("report_order_id", reportOrderId)
    .eq("company_id", caller.companyId)
    .order("created_at", { ascending: false });
  if (error) throw new Error("Could not load drawing samples");
  return (data ?? []).map((row) => toDrawingSample(row as SampleRow));
}

/**
 * Save one sample for a measurement. The strokes were validated by
 * zod in the function wrapper; this core re-verifies ownership:
 * the property is the caller's company's, and a named report must
 * sit on that same property.
 */
export async function saveDrawingSample(
  admin: SupabaseClient,
  userId: string,
  input: DrawingSampleSaveInput,
): Promise<DrawingSample> {
  const caller = await resolveCaller(admin, userId);
  requireWriteRole(caller);
  await requireCompanyProperty(admin, caller.companyId, input.property_id);
  if (input.report_order_id) {
    const { data: report, error } = await admin
      .from("roof_report_orders")
      .select("id, property_id")
      .eq("id", input.report_order_id)
      .maybeSingle();
    if (error) throw new Error("Could not load the measurement for this sample");
    if (!report || report.property_id !== input.property_id)
      throw new Error("That measurement does not belong to this property.");
  }
  const { data, error } = await admin
    .from("crm_drawing_samples")
    .insert({
      company_id: caller.companyId,
      property_id: input.property_id,
      report_order_id: input.report_order_id ?? null,
      source_drawing_id: input.source_drawing_id ?? null,
      name: input.name,
      strokes: input.strokes,
      created_by: userId,
    })
    .select(SAMPLE_COLUMNS)
    .single();
  if (error || !data) throw new Error("Could not save the drawing sample");
  return toDrawingSample(data as SampleRow);
}

/** Delete one of the caller's company's samples. Another company's
 * sample id simply does not resolve — no cross-company delete. */
export async function deleteDrawingSample(
  admin: SupabaseClient,
  userId: string,
  sampleId: string,
): Promise<{ ok: true }> {
  const caller = await resolveCaller(admin, userId);
  requireWriteRole(caller);
  const { data: existing, error: loadError } = await admin
    .from("crm_drawing_samples")
    .select("id, company_id")
    .eq("id", sampleId)
    .maybeSingle();
  if (loadError) throw new Error("Could not load the drawing sample");
  if (!existing || existing.company_id !== caller.companyId)
    throw new Error("That drawing sample does not belong to your company.");
  const { error } = await admin.from("crm_drawing_samples").delete().eq("id", sampleId);
  if (error) throw new Error("Could not delete the drawing sample");
  return { ok: true as const };
}
