import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import {
  canCreatePermitApplication,
  canCreatePermitInspection,
  canTransitionPermitApplication,
  canTransitionPermitInspection,
} from "@/lib/permitting-rules";
import {
  attemptPermitCustomerEmail,
  createPermitNotification,
  describePermit,
  documentAddedBody,
  inspectionRequestedBody,
  inspectionResultBody,
  inspectionResultEmail,
  inspectionResultNotification,
  inspectionScheduledBody,
  inspectionScheduledNotification,
  permitCreatedBody,
  permitStatusChangeEmail,
  permitStatusChangedBody,
  productApprovalRecordedBody,
  productApprovalVerifiedBody,
  recordPermitActivity,
  statusChangeNotification,
  sweepPermitExpirations,
  type PermitEmailTransport,
} from "@/lib/permit-notifications";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Json } from "@/integrations/supabase/types";
import {
  getHvhzInspectionMilestonesFromIssueDate,
  isHvhzJurisdiction,
  REQUIRED_INSPECTION_TYPES,
} from "@/lib/permit-inspection-schedule";
import {
  ISSUED_FAMILY_STATUSES,
  SUBMITTED_FAMILY_STATUSES,
  jobPermitStatusForApplications,
  type PermitApplicationStatus,
} from "@/lib/permitting-rules";
import type { RoofAssemblyRow } from "@/lib/roof-assemblies";
import { loadCompanyIdentity, type CompanyIdentityDb } from "@/lib/company-identity";

const applicationStatuses = [
  "draft",
  "ready_to_submit",
  "submitted",
  "under_review",
  "corrections_needed",
  "issued",
  "dry_in_inspection",
  "in_progress_inspection",
  "final_inspection",
  "closed",
  "rejected",
  "expired",
  "cancelled",
] as const;
const inspectionStatuses = ["requested", "scheduled", "passed", "failed", "cancelled"] as const;

const roofSystems = ["metal", "tile", "shingle", "tpo", "flat", "other"] as const;

const applicationInput = z.object({
  roof_job_id: z.string().uuid(),
  jurisdiction_name: z.string().trim().min(1).max(160),
  jurisdiction_code: z.string().trim().max(80).nullable().optional(),
  jurisdiction_id: z.string().uuid().nullable().optional(),
  permit_type: z.string().trim().min(1).max(120),
  application_status: z.enum(applicationStatuses).default("draft"),
  permit_number: z.string().trim().max(120).nullable().optional(),
  process_number: z.string().trim().max(120).nullable().optional(),
  portal_url: z.string().url().max(2048).nullable().optional(),
  submitted_at: z.string().datetime().nullable().optional(),
  issued_at: z.string().datetime().nullable().optional(),
  expires_at: z.string().date().nullable().optional(),
  fee_cents: z.number().int().nonnegative().nullable().optional(),
  roof_system: z.enum(roofSystems).nullable().optional(),
  underlayment: z.string().trim().max(300).nullable().optional(),
  attachment_method: z.string().trim().max(300).nullable().optional(),
  contract_value_cents: z.number().int().nonnegative().nullable().optional(),
  owner_name: z.string().trim().max(160).nullable().optional(),
  owner_email: z.string().trim().max(254).nullable().optional(),
  owner_phone: z.string().trim().max(40).nullable().optional(),
  owner_mailing_address: z.string().trim().max(400).nullable().optional(),
  folio_number: z.string().trim().max(80).nullable().optional(),
  legal_description: z.string().trim().max(4000).nullable().optional(),
  parcel_source: z.string().trim().max(200).nullable().optional(),
  parcel_reviewed_at: z.string().datetime().nullable().optional(),
  corrections_note: z.string().trim().max(4000).nullable().optional(),
  notes: z.string().max(10000).optional(),
  assembly_id: z.string().uuid().nullable().optional(),
});
const inspectionInput = z.object({
  application_id: z.string().uuid(),
  inspection_type: z.string().trim().min(1).max(120),
  scheduled_at: z.string().datetime().nullable().optional(),
  scheduling_status: z.enum(inspectionStatuses).default("requested"),
  confirmation_number: z.string().trim().max(120).nullable().optional(),
  completed_at: z.string().datetime().nullable().optional(),
  notes: z.string().max(5000).optional(),
});

// tenant-audit: reviewed — every server function is authenticated, resolves exactly one membership from the middleware-verified user ID, rejects non-admin roles, and applies company_id predicates to reads/writes. Job/application links are revalidated within that company; RLS and composite FKs remain defense in depth. Service-role access is never based on browser-supplied company IDs. The automation helpers below write crm_activity / crm_notifications rows only with the membership-derived companyId and a lead resolved through the company-scoped job link.
async function permitContext(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const db = supabaseAdmin as SupabaseClient;
  const { data: memberships, error } = await db
    .from("crm_company_memberships")
    .select("company_id,role")
    .eq("user_id", userId);
  if (error || !memberships?.length)
    throw new Error("No company membership is available for permitting.");
  if (memberships.length !== 1)
    throw new Error(
      "Permitting requires an active company selection; multiple company memberships were found.",
    );
  const membership = memberships[0];
  if (!membership) throw new Error("No company membership is available for permitting.");
  if (membership.role !== "owner" && membership.role !== "admin")
    throw new Error("Only company owners and administrators can manage permit records.");
  return { db, companyId: membership.company_id as string };
}

/**
 * The generated database types predate permit_jurisdictions and
 * permit_audit_log. Access to those two tables goes through these widened
 * seams (the same pattern the proposal-templates data layer uses) until
 * the generated types catch up.
 */
type PermitAuditInsert = {
  company_id: string;
  actor_id: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
};

async function insertPermitAuditRow(
  db: SupabaseClient,
  row: PermitAuditInsert,
): Promise<{ error: unknown }> {
  const widened = db as unknown as {
    from: (table: string) => {
      insert: (value: Record<string, unknown>) => Promise<{ error: unknown }>;
    };
  };
  return widened.from("permit_audit_log").insert(row);
}

/** One permit_jurisdictions row (shared record or a company's override). */
type PermitJurisdictionSavedRow = {
  id: string;
  company_id: string | null;
  code: string;
  county: string;
  municipality: string;
  portal_name: string;
  portal_url: string | null;
  property_appraiser_url: string | null;
  inspection_url: string | null;
  noc_threshold_cents: number;
  notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

type PermitJurisdictionsTable = {
  insert: (row: Record<string, unknown>) => {
    select: (columns: string) => {
      single: () => Promise<{ data: PermitJurisdictionSavedRow | null; error: unknown }>;
    };
  };
  update: (row: Record<string, unknown>) => {
    eq: (
      column: string,
      value: string,
    ) => {
      eq: (
        column: string,
        value: string,
      ) => {
        select: (columns: string) => {
          maybeSingle: () => Promise<{ data: PermitJurisdictionSavedRow | null; error: unknown }>;
        };
      };
    };
  };
  delete: () => {
    eq: (
      column: string,
      value: string,
    ) => {
      eq: (column: string, value: string) => Promise<{ error: unknown }>;
    };
  };
};

function jurisdictionsTable(db: SupabaseClient): PermitJurisdictionsTable {
  return (db as unknown as { from: (table: string) => PermitJurisdictionsTable }).from(
    "permit_jurisdictions",
  );
}

/**
 * The generated database types also predate roof_permit_affidavit_tracking
 * (migration 0083) and the description column on roof_cost_catalog
 * (migration 0071); both are read/written through widened seams.
 */
export type PermitAffidavitTrackingRow = {
  id: string;
  company_id: string;
  permit_application_id: string;
  status: string;
  signed_on: string | null;
  notarized_on: string | null;
  filed_on: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
};

type PermitAffidavitTable = {
  select: (columns: string) => {
    eq: (
      column: string,
      value: string,
    ) => {
      order: (
        column: string,
        options: { ascending: boolean },
      ) => Promise<{ data: PermitAffidavitTrackingRow[] | null; error: unknown }>;
    };
  };
  upsert: (
    row: Record<string, unknown>,
    options: { onConflict: string },
  ) => {
    select: (columns: string) => {
      single: () => Promise<{ data: PermitAffidavitTrackingRow | null; error: unknown }>;
    };
  };
};

function affidavitTable(db: SupabaseClient): PermitAffidavitTable {
  return (db as unknown as { from: (table: string) => PermitAffidavitTable }).from(
    "roof_permit_affidavit_tracking",
  );
}

export type MaterialCatalogApprovalRow = {
  id: string;
  system: string;
  item: string;
  description: string | null;
};

type MaterialCatalogTable = {
  select: (columns: string) => {
    order: (
      column: string,
      options: { ascending: boolean },
    ) => Promise<{ data: MaterialCatalogApprovalRow[] | null; error: unknown }>;
  };
};

function materialCatalogTable(db: SupabaseClient): MaterialCatalogTable {
  return (db as unknown as { from: (table: string) => MaterialCatalogTable }).from(
    "roof_cost_catalog",
  );
}

type PermitApplicationRow = {
  id: string;
  roof_job_id: string;
  permit_type: string | null;
  permit_number: string | null;
  jurisdiction_name: string | null;
  jurisdiction_code: string | null;
  application_status: string;
  expires_at: string | null;
  issued_at: string | null;
};

async function loadApplicationSummary(
  db: SupabaseClient,
  companyId: string,
  applicationId: string,
): Promise<PermitApplicationRow | null> {
  const { data } = await db
    .from("roof_permit_applications")
    .select(
      "id,roof_job_id,permit_type,permit_number,jurisdiction_name,jurisdiction_code,application_status,expires_at,issued_at",
    )
    .eq("id", applicationId)
    .eq("company_id", companyId)
    .maybeSingle();
  return (data as PermitApplicationRow | null) ?? null;
}

/**
 * The assembly_id column is a single-column FK (ON DELETE SET NULL), so
 * same-company integrity is enforced here: any assembly an application
 * references must belong to the caller's membership-derived company.
 */
async function assertAssemblyBelongsToCompany(
  db: SupabaseClient,
  companyId: string,
  assemblyId: string,
): Promise<void> {
  const { data } = await db
    .from("roof_assemblies")
    .select("id")
    .eq("id", assemblyId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (!data) throw new Error("Select a roof assembly belonging to your company.");
}

/** Resolve the customer contact for a job through its company-scoped lead. */
async function customerContactForJob(
  db: SupabaseClient,
  companyId: string,
  jobId: string,
): Promise<{ leadId: string | null; name: string | null; email: string | null }> {
  const { data: job } = await db
    .from("roof_jobs")
    .select("lead_id")
    .eq("id", jobId)
    .eq("company_id", companyId)
    .maybeSingle();
  const leadId = (job?.lead_id as string | null) ?? null;
  if (!leadId) return { leadId: null, name: null, email: null };
  const { data: lead } = await db
    .from("leads")
    .select("name,email")
    .eq("id", leadId)
    .eq("company_id", companyId)
    .maybeSingle();
  const rawEmail = typeof lead?.email === "string" ? lead.email.trim() : "";
  return {
    leadId,
    name: (lead?.name as string | null) ?? null,
    email: rawEmail.includes("@") ? rawEmail : null,
  };
}

async function permitEmailTransport(): Promise<PermitEmailTransport> {
  const smtp = await import("@/lib/smtp.server");
  return {
    missingConfig: smtp.missingSmtpConfig,
    send: (input) => smtp.sendSmtpMessage({ ...input, attachments: [] }),
  };
}

/** Create permit inspection records and CRM follow-up tasks once when issued. */
async function scheduleHvhzInspectionMilestones(
  db: SupabaseClient,
  companyId: string,
  application: PermitApplicationRow,
  leadId: string | null,
): Promise<void> {
  const milestones = getHvhzInspectionMilestonesFromIssueDate(application.issued_at);
  const { data: existingInspections, error: inspectionReadError } = await db
    .from("roof_permit_inspections")
    .select("inspection_type")
    .eq("company_id", companyId)
    .eq("application_id", application.id);
  if (inspectionReadError) throw inspectionReadError;

  const existingTypes = new Set((existingInspections ?? []).map((item) => item.inspection_type));
  const inspectionRows = milestones
    .filter((item) => !existingTypes.has(item.inspectionType))
    .map((item) => ({
      company_id: companyId,
      application_id: application.id,
      inspection_type: item.inspectionType,
      scheduled_at: item.scheduledAt,
      scheduling_status: "scheduled",
      notes:
        "CRM planning target created after permit approval. This is not a municipality booking or confirmation; verify availability and enter the official confirmation number.",
    }));

  const permitReference =
    application.permit_number?.trim() ||
    `${application.permit_type ?? "Roofing permit"} · ${application.id.slice(0, 8)}`;
  const taskRows = milestones.map((item) => ({
    company_id: companyId,
    lead_id: leadId,
    title: `Permit inspection — ${item.inspectionType} — ${permitReference}`,
    due_at: item.scheduledAt,
  }));
  const taskTitles = taskRows.map((item) => item.title);
  const { data: existingTasks, error: taskReadError } = await db
    .from("crm_tasks")
    .select("title")
    .filter("company_id", "eq", companyId)
    .in("title", taskTitles);
  if (taskReadError) throw taskReadError;
  const existingTaskTitles = new Set((existingTasks ?? []).map((item) => item.title));

  if (inspectionRows.length) {
    const { error } = await db.from("roof_permit_inspections").insert(inspectionRows);
    if (error) throw error;
  }
  const missingTasks = taskRows.filter((item) => !existingTaskTitles.has(item.title));
  if (missingTasks.length) {
    const { error } = await db.from("crm_tasks").insert(missingTasks as never);
    if (error) throw error;
  }
}

/**
 * For non-HVHZ jurisdictions there is no verified dated milestone pattern,
 * so approval creates the three required inspection records unscheduled;
 * staff schedule each one with the authority. Idempotent by inspection
 * type, backed by the partial unique index on (application_id,
 * inspection_type) for non-cancelled records.
 */
async function createRequiredInspectionRecords(
  db: SupabaseClient,
  companyId: string,
  application: PermitApplicationRow,
): Promise<void> {
  const { data: existingInspections, error } = await db
    .from("roof_permit_inspections")
    .select("inspection_type")
    .eq("company_id", companyId)
    .eq("application_id", application.id)
    .neq("scheduling_status", "cancelled");
  if (error) throw error;
  const existingTypes = new Set((existingInspections ?? []).map((item) => item.inspection_type));
  const rows = REQUIRED_INSPECTION_TYPES.filter((type) => !existingTypes.has(type)).map(
    (inspectionType) => ({
      company_id: companyId,
      application_id: application.id,
      inspection_type: inspectionType,
      scheduled_at: null,
      scheduling_status: "requested",
      notes:
        "Required inspection created automatically when the permit was approved. Schedule it with the permitting authority and record the official confirmation; nothing has been booked with the municipality.",
    }),
  );
  if (rows.length) {
    const { error: insertError } = await db.from("roof_permit_inspections").insert(rows);
    if (insertError) throw insertError;
  }
}

/**
 * Keep the legacy job-level permit flag (roof_jobs.permit_status, shown in
 * the Jobs and Permitting views) in step with the job's permit applications.
 * The application records are the system of record; the flag is recomputed
 * from all of the job's applications after every create, status change, or
 * delete so it can no longer sit at "not_started" while an application for
 * the same job is approved or closed. Best-effort: the flag is a display
 * summary, so a sync failure must never fail the permit action itself — the
 * next application change recomputes it.
 */
async function syncJobPermitStatus(
  db: SupabaseClient,
  companyId: string,
  jobId: string,
): Promise<void> {
  try {
    const { data, error } = await db
      .from("roof_permit_applications")
      .select("application_status")
      .eq("company_id", companyId)
      .eq("roof_job_id", jobId);
    if (error) return;
    const flag = jobPermitStatusForApplications(
      (data ?? []).map((row) => row.application_status as PermitApplicationStatus),
    );
    await db
      .from("roof_jobs")
      .update({ permit_status: flag })
      .eq("id", jobId)
      .eq("company_id", companyId);
  } catch {
    // Display-flag sync only; the application record remains the truth.
  }
}

/**
 * Automation for an application status change: audit row, in-app
 * notification, and a best-effort customer email whose real outcome is
 * itself recorded in the activity log. Never throws.
 */
async function onPermitStatusChanged(
  db: SupabaseClient,
  companyId: string,
  application: PermitApplicationRow,
  fromStatus: string,
  toStatus: string,
): Promise<void> {
  const contact = await customerContactForJob(db, companyId, application.roof_job_id);
  if (toStatus === "issued") {
    const hvhz = isHvhzJurisdiction(application.jurisdiction_name, application.jurisdiction_code);
    try {
      if (hvhz) {
        await scheduleHvhzInspectionMilestones(db, companyId, application, contact.leadId);
      } else {
        await createRequiredInspectionRecords(db, companyId, application);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown database error";
      await createPermitNotification(db, {
        companyId,
        kind: "permit_status_changed",
        title: "Inspection milestone setup needs attention",
        body: `The permit was marked issued, but automatic CRM inspection planning failed: ${detail.slice(0, 500)}. Add the Dry-In / Tin-Cap, In-Progress, and Final inspection records manually. No municipal appointment was booked.`,
        applicationId: application.id,
      });
    }
  }
  await recordPermitActivity(db, {
    companyId,
    leadId: contact.leadId,
    body: permitStatusChangedBody(application, fromStatus, toStatus),
  });
  const note = statusChangeNotification(application, fromStatus, toStatus);
  await createPermitNotification(db, {
    companyId,
    kind: note.kind,
    title: note.title,
    body: note.body,
    applicationId: application.id,
  });
  if (contact.email) {
    const identity = await loadCompanyIdentity(db as unknown as CompanyIdentityDb, companyId);
    const email = permitStatusChangeEmail(
      application,
      toStatus,
      contact.name ?? "there",
      identity.name,
    );
    await attemptPermitCustomerEmail(db, {
      companyId,
      leadId: contact.leadId,
      to: contact.email,
      subject: email.subject,
      message: email.message,
      transport: await permitEmailTransport(),
    });
  }
  await syncJobPermitStatus(db, companyId, application.roof_job_id);
}

/** Automation for a recorded inspection outcome (passed/failed). Never throws. */
async function onInspectionResult(
  db: SupabaseClient,
  companyId: string,
  application: PermitApplicationRow,
  inspection: { inspection_type: string | null; scheduled_at: string | null },
  result: "passed" | "failed",
): Promise<void> {
  const contact = await customerContactForJob(db, companyId, application.roof_job_id);
  await recordPermitActivity(db, {
    companyId,
    leadId: contact.leadId,
    body: inspectionResultBody(inspection, application, result),
  });
  const note = inspectionResultNotification(inspection, application, result);
  await createPermitNotification(db, {
    companyId,
    kind: note.kind,
    title: note.title,
    body: note.body,
    applicationId: application.id,
  });
  if (contact.email) {
    const identity = await loadCompanyIdentity(db as unknown as CompanyIdentityDb, companyId);
    const email = inspectionResultEmail(
      inspection,
      application,
      result,
      contact.name ?? "there",
      identity.name,
    );
    await attemptPermitCustomerEmail(db, {
      companyId,
      leadId: contact.leadId,
      to: contact.email,
      subject: email.subject,
      message: email.message,
      transport: await permitEmailTransport(),
    });
  }
}

export const getPermitWorkspace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const [{ data: applications, error: applicationsError }, { data: jobs, error: jobsError }] =
      await Promise.all([
        db
          .from("roof_permit_applications")
          .select("*")
          .eq("company_id", companyId)
          .order("updated_at", { ascending: false }),
        db
          .from("roof_jobs")
          .select(
            "id,title,status,property_id,company_id,drawing_id,lead_id,proposal_id,budget_cents",
          )
          .eq("company_id", companyId)
          .order("created_at", { ascending: false }),
      ]);
    if (applicationsError || jobsError) throw new Error("Could not load company permit records.");
    // Expiration sweep: runs whenever the permits workspace loads and
    // creates each threshold notification once per permit (dedupe key).
    // Best-effort — the writers never throw, and a workspace load must not
    // fail because the notifications table is not migrated yet.
    try {
      await sweepPermitExpirations(
        db,
        companyId,
        (applications ?? []) as PermitApplicationRow[],
        new Date().toISOString().slice(0, 10),
      );
    } catch {
      // Notifications are additive; ignore sweep failures on load.
    }
    // Product-approval expiry sweep: an approval whose recorded expiration
    // date has passed is marked expired so registers and readiness checks
    // never present it as current. Best-effort, like the permit sweep.
    try {
      const today = new Date().toISOString().slice(0, 10);
      await db
        .from("roof_product_approvals")
        .update({ approval_status: "expired" })
        .eq("company_id", companyId)
        .in("approval_status", ["unverified", "verified"])
        .not("expires_on", "is", null)
        .lt("expires_on", today);
    } catch {
      // Additive; ignore sweep failures on load.
    }
    const { data: companyProfile, error: companyProfileError } = await db
      .from("crm_companies")
      .select("name")
      .eq("id", companyId)
      .single();
    if (companyProfileError || !companyProfile)
      throw new Error("Could not load the company permit profile.");
    const { data: permitSettings } = await db
      .from("crm_company_permit_settings")
      .select(
        "qualifier_name,ccc_license_number,qualifier_phone,qualifier_email,company_legal_name,company_address_line,company_city,company_state,company_zip,company_phone,company_email",
      )
      .eq("company_id", companyId)
      .maybeSingle();
    // Jurisdiction records (shared + this company's overrides) and the
    // trigger-written audit history. Both are additive: if their migration
    // has not been applied yet the workspace still loads without them. The
    // generated database types predate both tables, so rows are read
    // through a widened client and typed explicitly here.
    type PermitJurisdictionRow = {
      id: string;
      company_id: string | null;
      code: string;
      county: string;
      municipality: string;
      portal_name: string;
      portal_url: string | null;
      property_appraiser_url: string | null;
      inspection_url: string | null;
      noc_threshold_cents: number;
      notes: string;
      created_at: string;
      updated_at: string;
    };
    type PermitAuditRow = {
      id: string;
      company_id: string;
      actor_id: string | null;
      entity_type: string;
      entity_id: string;
      action: string;
      // JSONB snapshots: typed as Json (not Record<string, unknown>) so the
      // server-function return value stays serializable — `unknown` values
      // fail TanStack's serializability check and collapse the client-side
      // result type to {}.
      before_data: Json | null;
      after_data: Json | null;
      created_at: string;
    };
    const widenedDb = db as unknown as {
      from: (table: string) => {
        select: (columns: string) => {
          or: (filter: string) => {
            order: (
              column: string,
              options: { ascending: boolean },
            ) => {
              order: (
                column: string,
                options: { ascending: boolean },
              ) => Promise<{ data: PermitJurisdictionRow[] | null }>;
            };
          };
          eq: (
            column: string,
            value: string,
          ) => {
            order: (
              column: string,
              options: { ascending: boolean },
            ) => {
              limit: (count: number) => Promise<{ data: PermitAuditRow[] | null }>;
            };
          };
          insert: (row: Record<string, unknown>) => Promise<{ error: unknown }>;
        };
      };
    };
    let jurisdictions: PermitJurisdictionRow[] = [];
    try {
      const { data: jurisdictionRows } = await widenedDb
        .from("permit_jurisdictions")
        .select("*")
        .or(`company_id.is.null,company_id.eq.${companyId}`)
        .order("county", { ascending: true })
        .order("municipality", { ascending: true });
      jurisdictions = jurisdictionRows ?? [];
    } catch {
      jurisdictions = [];
    }
    let auditEntries: PermitAuditRow[] = [];
    try {
      const { data: auditRows } = await widenedDb
        .from("permit_audit_log")
        .select("*")
        .eq("company_id", companyId)
        .order("created_at", { ascending: false })
        .limit(200);
      auditEntries = auditRows ?? [];
    } catch {
      auditEntries = [];
    }
    const applicationIds = (applications ?? []).map((item) => item.id);
    const { data: inspections, error: inspectionsError } = applicationIds.length
      ? await db
          .from("roof_permit_inspections")
          .select("*")
          .eq("company_id", companyId)
          .in("application_id", applicationIds)
          .order("scheduled_at", { ascending: true })
      : { data: [], error: null };
    if (inspectionsError) throw new Error("Could not load permit inspections.");
    const { data: approvals, error: approvalsError } = await db
      .from("roof_product_approvals")
      .select("*")
      .eq("company_id", companyId)
      .order("updated_at", { ascending: false });
    if (approvalsError) throw new Error("Could not load roof product approval records.");
    const { data: nocTracking, error: nocError } = await db
      .from("roof_permit_noc_tracking")
      .select("*")
      .eq("company_id", companyId)
      .order("updated_at", { ascending: false });
    if (nocError) throw new Error("Could not load Notice of Commencement tracking records.");
    // Affidavit tracking and the materials catalog (for the approval
    // references its descriptions carry) are additive: if either read
    // fails — e.g. the migration has not been applied yet — the workspace
    // still loads without them.
    let affidavitTracking: PermitAffidavitTrackingRow[] = [];
    try {
      const { data: affidavitRows } = await affidavitTable(db)
        .select("*")
        .eq("company_id", companyId)
        .order("updated_at", { ascending: false });
      affidavitTracking = affidavitRows ?? [];
    } catch {
      affidavitTracking = [];
    }
    let materialCatalog: MaterialCatalogApprovalRow[] = [];
    try {
      const { data: catalogRows } = await materialCatalogTable(db)
        .select("id,system,item,description")
        .order("item", { ascending: true });
      materialCatalog = catalogRows ?? [];
    } catch {
      materialCatalog = [];
    }
    // All company properties (not only job-linked ones): the permit form
    // starts from an address and must be able to match a property that has
    // drawings but no job yet, so a job can be found or created for it.
    const { data: properties, error: propertiesError } = await db
      .from("crm_properties")
      .select("id,address,customer_id")
      .eq("company_id", companyId)
      .order("created_at", { ascending: false });
    if (propertiesError) throw new Error("Could not load company properties.");
    const propertyIds = [
      ...new Set(
        [
          ...(jobs ?? []).map((job) => job.property_id),
          ...(properties ?? []).map((property) => property.id),
        ].filter(Boolean),
      ),
    ];
    // Company customers, leads and proposals feed the permit form's
    // auto-fill (owner/contact from the customer or lead record, contract
    // value from the latest proposal). Company-scoped like everything else.
    const [{ data: customers }, { data: leads }, { data: proposals }] = await Promise.all([
      db
        .from("crm_customers")
        .select("id,name,email,phone,billing_address,source_lead_id")
        .eq("company_id", companyId),
      db
        .from("leads")
        .select("id,name,email,phone,address,customer_id")
        .eq("company_id", companyId),
      db
        .from("proposals")
        .select("id,lead_id,property_id,amount,created_at")
        .eq("company_id", companyId)
        .eq("is_template", false)
        .order("created_at", { ascending: false }),
    ]);
    // Permit packets reuse the latest saved roof drawing for the selected
    // company's job property; no diagram is fabricated when measurements are absent.
    const { data: roofDrawings, error: roofDrawingsError } = propertyIds.length
      ? await db
          .from("roof_drawings")
          .select("id,property_id,title,geometry,measurements,revision,created_at")
          .in("property_id", propertyIds)
          .order("created_at", { ascending: false })
      : { data: [], error: null };
    if (roofDrawingsError) throw new Error("Could not load saved roof measurements.");
    type PermitNotificationRow = {
      id: string;
      company_id: string;
      kind: string;
      title: string;
      body: string;
      permit_application_id: string | null;
      dedupe_key: string | null;
      read_at: string | null;
      created_at: string;
    };
    let notifications: PermitNotificationRow[] = [];
    try {
      const { data: notificationRows } = await db
        .from("crm_notifications")
        .select("*")
        .eq("company_id", companyId)
        .order("created_at", { ascending: false })
        .limit(50);
      notifications = (notificationRows ?? []) as PermitNotificationRow[];
    } catch {
      notifications = [];
    }
    // Roof assemblies + the material catalog they reference. Best-effort
    // like notifications: the assemblies table arrives with migration
    // 0084, and a workspace load must not fail before it is applied.
    let assemblies: RoofAssemblyRow[] = [];
    try {
      const { data: assemblyRows } = await db
        .from("roof_assemblies")
        .select("*")
        .eq("company_id", companyId)
        .order("system", { ascending: true })
        .order("name", { ascending: true });
      assemblies = (assemblyRows ?? []) as unknown as RoofAssemblyRow[];
    } catch {
      assemblies = [];
    }
    const { data: catalogRows } = await db
      .from("roof_cost_catalog")
      .select("id,system,item,unit,unit_cents,description,category")
      .order("system", { ascending: true })
      .order("item", { ascending: true });
    // Generated database types predate the company permit-settings columns;
    // widen the row the same way other post-migration columns are read.
    const settingsRow = permitSettings as {
      qualifier_name?: string | null;
      ccc_license_number?: string | null;
      qualifier_phone?: string | null;
      qualifier_email?: string | null;
      company_legal_name?: string | null;
      company_address_line?: string | null;
      company_city?: string | null;
      company_state?: string | null;
      company_zip?: string | null;
      company_phone?: string | null;
      company_email?: string | null;
    } | null;
    return {
      notifications,
      jurisdictions,
      auditEntries,
      assemblies,
      catalog: catalogRows ?? [],
      permitSettings: {
        company_name: companyProfile.name,
        company_legal_name: settingsRow?.company_legal_name ?? "",
        company_address_line: settingsRow?.company_address_line ?? "",
        company_city: settingsRow?.company_city ?? "",
        company_state: settingsRow?.company_state ?? "",
        company_zip: settingsRow?.company_zip ?? "",
        company_phone: settingsRow?.company_phone ?? "",
        company_email: settingsRow?.company_email ?? "",
        qualifier_name: settingsRow?.qualifier_name ?? "",
        ccc_license_number: settingsRow?.ccc_license_number ?? "",
        qualifier_phone: settingsRow?.qualifier_phone ?? "",
        qualifier_email: settingsRow?.qualifier_email ?? "",
      },
      roofDrawings: roofDrawings ?? [],
      applications: applications ?? [],
      inspections: inspections ?? [],
      approvals: approvals ?? [],
      nocTracking: nocTracking ?? [],
      affidavitTracking,
      materialCatalog,
      properties: properties ?? [],
      customers: customers ?? [],
      leads: leads ?? [],
      proposals: proposals ?? [],
      jobs: (jobs ?? []).map((job) => ({
        ...job,
        address: properties?.find((property) => property.id === job.property_id)?.address ?? "",
      })),
    };
  });

/**
 * Find the company's existing job for a property, or create one so a
 * permit application always has a job to link to. The created job is
 * titled from the property address and linked to the property, its
 * customer (through the customer's source lead, or a lead carrying the
 * customer), the latest proposal for the property, and the property's
 * latest saved drawing — some properties (e.g. 2602 W 71st Pl) have
 * drawings but were never given a job.
 */
export const findOrCreatePermitJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({ property_id: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: property } = await db
      .from("crm_properties")
      .select("id,address,customer_id")
      .eq("id", data.property_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!property) throw new Error("Select a property belonging to your company.");
    const { data: existing } = await db
      .from("roof_jobs")
      .select("id,title,status,property_id,company_id,drawing_id,lead_id,proposal_id,budget_cents")
      .eq("company_id", companyId)
      .eq("property_id", property.id)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (existing) return { job: { ...existing, address: property.address }, created: false };

    let leadId: string | null = null;
    if (property.customer_id) {
      const { data: customer } = await db
        .from("crm_customers")
        .select("source_lead_id")
        .eq("id", property.customer_id)
        .eq("company_id", companyId)
        .maybeSingle();
      leadId = (customer?.source_lead_id as string | null) ?? null;
      if (!leadId) {
        const { data: lead } = await db
          .from("leads")
          .select("id")
          .eq("company_id", companyId)
          .eq("customer_id", property.customer_id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        leadId = (lead?.id as string | null) ?? null;
      }
    }
    const { data: proposal } = await db
      .from("proposals")
      .select("id")
      .eq("company_id", companyId)
      .eq("is_template", false)
      .or(
        leadId
          ? `property_id.eq.${property.id},lead_id.eq.${leadId}`
          : `property_id.eq.${property.id}`,
      )
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const { data: drawing } = await db
      .from("roof_drawings")
      .select("id")
      .eq("property_id", property.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const { data: created, error } = await db
      .from("roof_jobs")
      .insert({
        company_id: companyId,
        property_id: property.id,
        title: property.address,
        lead_id: leadId,
        proposal_id: (proposal?.id as string | null) ?? null,
        drawing_id: (drawing?.id as string | null) ?? null,
      })
      .select("id,title,status,property_id,company_id,drawing_id,lead_id,proposal_id,budget_cents")
      .single();
    if (error || !created) throw new Error("Could not create a job for this property.");
    return { job: { ...created, address: property.address }, created: true };
  });

export const createPermitApplication = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => applicationInput.parse(raw))
  .handler(async ({ data, context }) => {
    if (
      !canCreatePermitApplication(data.application_status, {
        permit_number: data.permit_number ?? null,
        submitted_at: data.submitted_at ?? null,
        issued_at: data.issued_at ?? null,
      })
    ) {
      throw new Error(
        "New permit applications must start as drafts. Record submission and issuance through the permit workflow.",
      );
    }
    const { db, companyId } = await permitContext(context.userId);
    const { data: job } = await db
      .from("roof_jobs")
      .select("id,lead_id")
      .eq("id", data.roof_job_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!job) throw new Error("Select a roofing job belonging to your company.");
    if (data.assembly_id) await assertAssemblyBelongsToCompany(db, companyId, data.assembly_id);
    const { data: saved, error } = await db
      .from("roof_permit_applications")
      .insert({ ...data, company_id: companyId, created_by: context.userId })
      .select("*")
      .single();
    if (error || !saved) throw new Error("Could not save the permit application.");
    await recordPermitActivity(db, {
      companyId,
      leadId: (job.lead_id as string | null) ?? null,
      body: permitCreatedBody(saved as PermitApplicationRow),
    });
    await syncJobPermitStatus(db, companyId, data.roof_job_id);
    return saved;
  });

export const updatePermitApplication = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        changes: applicationInput.partial().omit({ roof_job_id: true }),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: current, error: currentError } = await db
      .from("roof_permit_applications")
      .select(
        "application_status,permit_number,submitted_at,issued_at,expires_at,notes,corrections_note,updated_at,roof_job_id,permit_type,jurisdiction_name",
      )
      .eq("id", data.id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (currentError || !current)
      throw new Error("Permit application was not found in your company.");
    if (data.changes.assembly_id)
      await assertAssemblyBelongsToCompany(db, companyId, data.changes.assembly_id);
    const nextStatus = data.changes.application_status;
    if (
      nextStatus &&
      !canTransitionPermitApplication(
        current.application_status as import("@/lib/permitting-rules").PermitApplicationStatus,
        nextStatus,
      )
    ) {
      throw new Error("Invalid permit application status transition.");
    }
    const resultingApplication = { ...current, ...data.changes };
    // Validate invariants against the resulting record, not only an explicit
    // status transition. Detail-only edits must not invalidate an issued permit.
    if (
      (ISSUED_FAMILY_STATUSES as readonly string[]).includes(
        resultingApplication.application_status,
      ) &&
      (!(resultingApplication.permit_number ?? "").trim() || !resultingApplication.issued_at)
    ) {
      throw new Error("An issued permit must retain its official permit number and issue date.");
    }
    if (nextStatus === "rejected" && !data.changes.notes?.trim()) {
      throw new Error(
        "Recording a rejection requires the municipality rejection reason in the notes.",
      );
    }
    if (
      nextStatus === "corrections_needed" &&
      !(data.changes.corrections_note ?? current.corrections_note ?? "").trim()
    ) {
      throw new Error(
        "Recording corrections needed requires the correction details from the reviewer.",
      );
    }
    if (
      (SUBMITTED_FAMILY_STATUSES as readonly string[]).includes(
        resultingApplication.application_status,
      ) &&
      !resultingApplication.submitted_at
    ) {
      throw new Error("A submitted application must retain its actual submission timestamp.");
    }
    if (resultingApplication.application_status === "expired" && !resultingApplication.issued_at) {
      throw new Error("An expired permit must retain its issue date.");
    }
    const { data: saved, error } = await db
      .from("roof_permit_applications")
      .update(data.changes)
      .eq("id", data.id)
      .eq("company_id", companyId)
      .eq("updated_at", current.updated_at)
      .select("*")
      .maybeSingle();
    if (error) throw new Error("Could not update this permit application.");
    if (!saved)
      throw new Error(
        "This permit application changed in another session. Reload it and retry your update.",
      );
    if (nextStatus && nextStatus !== current.application_status) {
      await onPermitStatusChanged(
        db,
        companyId,
        saved as PermitApplicationRow,
        current.application_status as string,
        nextStatus,
      );
    }
    return saved;
  });

export const recordPermitRejection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        reason: z.string().trim().min(1).max(4000),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: current, error: currentError } = await db
      .from("roof_permit_applications")
      .select(
        "application_status,notes,updated_at,roof_job_id,permit_type,permit_number,jurisdiction_name",
      )
      .eq("id", data.id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (currentError || !current)
      throw new Error("Permit application was not found in your company.");
    if (
      !canTransitionPermitApplication(
        current.application_status as import("@/lib/permitting-rules").PermitApplicationStatus,
        "rejected",
      )
    )
      throw new Error(
        "Only a submitted or under-review permit application can be recorded as rejected.",
      );
    const timestamp = new Date().toISOString();
    const existingNotes = String(current.notes ?? "").trim();
    const notes = existingNotes
      ? `${existingNotes}\n\nRejection reason (recorded ${timestamp}): ${data.reason}`
      : `Rejection reason (recorded ${timestamp}): ${data.reason}`;
    const { data: saved, error } = await db
      .from("roof_permit_applications")
      .update({ application_status: "rejected", notes })
      .eq("id", data.id)
      .eq("company_id", companyId)
      .eq("updated_at", current.updated_at)
      .select("*")
      .maybeSingle();
    if (error) throw new Error("Could not record the permit rejection.");
    if (!saved)
      throw new Error(
        "This permit application changed in another session. Reload it and retry recording the rejection.",
      );
    await onPermitStatusChanged(
      db,
      companyId,
      saved as PermitApplicationRow,
      current.application_status as string,
      "rejected",
    );
    return saved;
  });

export const createPermitInspection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => inspectionInput.parse(raw))
  .handler(async ({ data, context }) => {
    if (
      !canCreatePermitInspection(data.scheduling_status, {
        scheduled_at: data.scheduled_at ?? null,
        completed_at: data.completed_at ?? null,
      })
    ) {
      throw new Error(
        "New inspections must start as requested. Confirm an appointment before recording an outcome.",
      );
    }
    const { db, companyId } = await permitContext(context.userId);
    const { data: application } = await db
      .from("roof_permit_applications")
      .select("id")
      .eq("id", data.application_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!application) throw new Error("Select a permit application belonging to your company.");
    const { data: saved, error } = await db
      .from("roof_permit_inspections")
      .insert({ ...data, company_id: companyId, created_by: context.userId })
      .select("*")
      .single();
    if (error || !saved) throw new Error("Could not save the inspection.");
    const applicationSummary = await loadApplicationSummary(db, companyId, data.application_id);
    if (applicationSummary) {
      const contact = await customerContactForJob(db, companyId, applicationSummary.roof_job_id);
      await recordPermitActivity(db, {
        companyId,
        leadId: contact.leadId,
        body: inspectionRequestedBody(saved, applicationSummary),
      });
    }
    return saved;
  });

export const updatePermitInspection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        changes: inspectionInput.partial().omit({ application_id: true }),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: current, error: currentError } = await db
      .from("roof_permit_inspections")
      .select(
        "scheduling_status,scheduled_at,completed_at,updated_at,application_id,inspection_type",
      )
      .eq("id", data.id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (currentError || !current) throw new Error("Inspection was not found in your company.");
    const nextStatus = data.changes.scheduling_status;
    if (
      nextStatus &&
      !canTransitionPermitInspection(
        current.scheduling_status as import("@/lib/permitting-rules").PermitInspectionStatus,
        nextStatus,
      )
    ) {
      throw new Error("Invalid inspection status transition.");
    }
    const resultingInspection = { ...current, ...data.changes };
    // Keep required dates intact during detail-only edits as well as transitions.
    if (
      ["scheduled", "passed", "failed"].includes(resultingInspection.scheduling_status) &&
      !resultingInspection.scheduled_at
    ) {
      throw new Error(
        "A scheduled inspection or recorded outcome must retain its confirmed appointment date and time.",
      );
    }
    if (
      ["passed", "failed"].includes(resultingInspection.scheduling_status) &&
      !resultingInspection.completed_at
    ) {
      throw new Error("A recorded inspection outcome must retain its completion timestamp.");
    }
    const { data: saved, error } = await db
      .from("roof_permit_inspections")
      .update(data.changes)
      .eq("id", data.id)
      .eq("company_id", companyId)
      .eq("updated_at", current.updated_at)
      .select("*")
      .maybeSingle();
    if (error) throw new Error("Could not update this inspection.");
    if (!saved)
      throw new Error(
        "This inspection changed in another session. Reload it and retry your update.",
      );
    if (nextStatus && nextStatus !== current.scheduling_status) {
      const application = await loadApplicationSummary(
        db,
        companyId,
        current.application_id as string,
      );
      if (application) {
        if (nextStatus === "scheduled") {
          const contact = await customerContactForJob(db, companyId, application.roof_job_id);
          await recordPermitActivity(db, {
            companyId,
            leadId: contact.leadId,
            body: inspectionScheduledBody(saved, application),
          });
          const note = inspectionScheduledNotification(saved, application);
          await createPermitNotification(db, {
            companyId,
            kind: note.kind,
            title: note.title,
            body: note.body,
            applicationId: application.id,
          });
        } else if (nextStatus === "passed" || nextStatus === "failed") {
          await onInspectionResult(db, companyId, application, saved, nextStatus);
        } else if (nextStatus === "cancelled") {
          const contact = await customerContactForJob(db, companyId, application.roof_job_id);
          await recordPermitActivity(db, {
            companyId,
            leadId: contact.leadId,
            body: `${(saved.inspection_type as string) || "Inspection"} inspection cancelled for ${describePermit(application)}.`,
          });
        }
      }
    }
    return saved;
  });

const productApprovalInput = z
  .object({
    permit_application_id: z.string().uuid(),
    approval_kind: z.enum([
      "miami_dade_noa",
      "florida_product_approval",
      "ul_listing",
      "fire_directory",
    ]),
    approval_number: z.string().trim().min(1).max(120),
    manufacturer: z.string().trim().min(1).max(160),
    product_name: z.string().trim().min(1).max(200),
    product_category: z.string().trim().max(120).optional(),
    expires_on: z.string().date().nullable().optional(),
    hvhz_status: z.enum(["yes", "no", "unknown"]).default("unknown"),
    system_description: z.string().max(4000).optional(),
    installation_limitations: z.string().max(4000).optional(),
    source_url: z.string().url().max(2048).nullable().optional(),
    code_edition: z.enum(["2023_8th", "2026_9th", "legacy", "unknown"]).default("unknown"),
    code_edition_source_url: z.string().url().max(2048).nullable().optional(),
    code_edition_notes: z.string().max(2000).optional(),
  })
  .superRefine((value, context) => {
    if (value.code_edition !== "unknown" && !value.code_edition_source_url) {
      context.addIssue({
        code: "custom",
        path: ["code_edition_source_url"],
        message: "Cite the source that identifies the code edition for this approval.",
      });
    }
  });

export const createRoofProductApproval = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => productApprovalInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: application } = await db
      .from("roof_permit_applications")
      .select("id")
      .eq("id", data.permit_application_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!application) throw new Error("Select a permit application belonging to your company.");
    const { data: saved, error } = await db
      .from("roof_product_approvals")
      .insert({
        ...data,
        company_id: companyId,
        created_by: context.userId,
        approval_status: "unverified",
      })
      .select("*")
      .single();
    if (error || !saved) throw new Error("Could not save the product approval reference.");
    const applicationSummary = await loadApplicationSummary(
      db,
      companyId,
      data.permit_application_id,
    );
    if (applicationSummary) {
      const contact = await customerContactForJob(db, companyId, applicationSummary.roof_job_id);
      await recordPermitActivity(db, {
        companyId,
        leadId: contact.leadId,
        body: productApprovalRecordedBody(saved, applicationSummary),
      });
    }
    return saved;
  });

export const verifyRoofProductApproval = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({ id: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: current, error: currentError } = await db
      .from("roof_product_approvals")
      .select("approval_status,expires_on,updated_at,permit_application_id,approval_number")
      .eq("id", data.id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (currentError || !current)
      throw new Error("Product approval record was not found in your company.");
    if (current.approval_status === "revoked")
      throw new Error("A revoked approval cannot be marked verified.");
    const today = new Date().toISOString().slice(0, 10);
    if (current.expires_on && current.expires_on < today) {
      throw new Error(
        "This approval is past its recorded expiration date. Confirm its current status with the issuing authority before changing the record.",
      );
    }
    const { data: saved, error } = await db
      .from("roof_product_approvals")
      .update({
        approval_status: "verified",
        verified_at: new Date().toISOString(),
        verified_by: context.userId,
      })
      .eq("id", data.id)
      .eq("company_id", companyId)
      .eq("updated_at", current.updated_at)
      .select("*")
      .maybeSingle();
    if (error) throw new Error("Could not verify this product approval record.");
    if (!saved)
      throw new Error("This approval record changed in another session. Reload and retry.");
    const applicationSummary = await loadApplicationSummary(
      db,
      companyId,
      current.permit_application_id as string,
    );
    if (applicationSummary) {
      const contact = await customerContactForJob(db, companyId, applicationSummary.roof_job_id);
      await recordPermitActivity(db, {
        companyId,
        leadId: contact.leadId,
        body: productApprovalVerifiedBody(saved, applicationSummary),
      });
    }
    return saved;
  });

const permitNocInput = z
  .object({
    permit_application_id: z.string().uuid(),
    assessment_status: z.enum(["not_assessed", "required", "not_required"]),
    recording_status: z.enum(["not_started", "draft", "recorded"]),
    contract_value_cents: z.number().int().nonnegative().nullable().optional(),
    threshold_amount_cents: z.number().int().nonnegative().nullable().optional(),
    assessment_basis: z.string().max(3000).optional(),
    threshold_source_url: z.string().url().max(2048).nullable().optional(),
    recording_county: z.string().trim().max(100).optional(),
    instrument_number: z.string().trim().max(120).nullable().optional(),
    recorded_on: z.string().date().nullable().optional(),
    signed_on: z.string().date().nullable().optional(),
    notarized_on: z.string().date().nullable().optional(),
    clerk_receipt_url: z.string().url().max(2048).nullable().optional(),
    notes: z.string().max(4000).optional(),
  })
  .superRefine((value, context) => {
    if (value.recording_status === "recorded" && value.assessment_status !== "required") {
      context.addIssue({
        code: "custom",
        path: ["assessment_status"],
        message: "A recorded NOC must have an assessment marked required.",
      });
    }
    if (
      value.recording_status === "recorded" &&
      (!value.recording_county?.trim() || !value.instrument_number?.trim() || !value.recorded_on)
    ) {
      context.addIssue({
        code: "custom",
        path: ["recording_status"],
        message: "A recorded NOC requires county, instrument number, and recording date.",
      });
    }
    if (
      value.assessment_status !== "not_assessed" &&
      (!value.assessment_basis?.trim() || !value.threshold_source_url)
    ) {
      context.addIssue({
        code: "custom",
        path: ["assessment_basis"],
        message:
          "A required / not-required decision must cite the current jurisdiction source and assessment basis.",
      });
    }
    if (
      value.assessment_status === "required" &&
      (value.contract_value_cents == null || value.threshold_amount_cents == null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["threshold_amount_cents"],
        message:
          "A required NOC assessment must record both contract value and the verified threshold.",
      });
    }
  });

export const savePermitNocTracking = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => permitNocInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: application } = await db
      .from("roof_permit_applications")
      .select("id")
      .eq("id", data.permit_application_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!application) throw new Error("Select a permit application belonging to your company.");
    const { data: saved, error } = await db
      .from("roof_permit_noc_tracking")
      .upsert(
        { ...data, company_id: companyId, created_by: context.userId },
        { onConflict: "permit_application_id,company_id" },
      )
      .select("*")
      .single();
    if (error || !saved) throw new Error("Could not save the NOC tracking record.");
    return saved;
  });

const affidavitTrackingInput = z.object({
  permit_application_id: z.string().uuid(),
  status: z.enum(["not_prepared", "prepared", "signed", "notarized", "filed"]),
  signed_on: z.string().date().nullable().optional(),
  notarized_on: z.string().date().nullable().optional(),
  filed_on: z.string().date().nullable().optional(),
  notes: z.string().max(4000).optional(),
});

/**
 * Save the nailing affidavit's paper status. Every step is a human
 * confirmation recorded by staff — this function only stores what staff
 * enter; nothing advances an affidavit automatically.
 */
export const savePermitAffidavitTracking = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => affidavitTrackingInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { data: application } = await db
      .from("roof_permit_applications")
      .select("id")
      .eq("id", data.permit_application_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!application) throw new Error("Select a permit application belonging to your company.");
    const { data: saved, error } = await affidavitTable(db)
      .upsert(
        { ...data, company_id: companyId, created_by: context.userId },
        { onConflict: "permit_application_id,company_id" },
      )
      .select("*")
      .single();
    if (error || !saved) throw new Error("Could not save the affidavit tracking record.");
    return saved;
  });

/**
 * Record a completed permit-document upload in the audit trail. Uploads go
 * straight from the browser to the private permit-documents bucket, so the
 * client calls this after a successful upload; the storage path must match
 * the company/application folder the bucket policy enforces.
 */
export const recordPermitDocumentUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        application_id: z.string().uuid(),
        file_name: z.string().trim().min(1).max(255),
        storage_path: z.string().trim().min(1).max(1024),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const application = await loadApplicationSummary(db, companyId, data.application_id);
    if (!application) throw new Error("Permit application was not found in your company.");
    const expectedPrefix = `${companyId}/${data.application_id}/`;
    if (!data.storage_path.startsWith(expectedPrefix))
      throw new Error("Document path does not match this permit application.");
    // Best-effort audit-log row alongside the activity entry; the upload
    // itself has already succeeded and must not fail on logging.
    try {
      await insertPermitAuditRow(db, {
        company_id: companyId,
        actor_id: context.userId,
        entity_type: "roof_permit_applications",
        entity_id: data.application_id,
        action: "document_uploaded",
        before_data: null,
        after_data: { file_name: data.file_name, storage_path: data.storage_path },
      });
    } catch {
      // Audit logging is additive here.
    }
    const contact = await customerContactForJob(db, companyId, application.roof_job_id);
    await recordPermitActivity(db, {
      companyId,
      leadId: contact.leadId,
      body: documentAddedBody(application, data.file_name),
    });
    return { recorded: true };
  });

export const markPermitNotificationRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({ id: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { error } = await db
      .from("crm_notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("company_id", companyId);
    if (error) throw new Error("Could not mark this notification as read.");
    return { ok: true };
  });

const permitSettingsInput = z.object({
  company_name: z.string().trim().min(1).max(160).optional(),
  company_legal_name: z.string().trim().max(200).nullable().optional(),
  company_address_line: z.string().trim().max(300).nullable().optional(),
  company_city: z.string().trim().max(120).nullable().optional(),
  company_state: z.string().trim().max(60).nullable().optional(),
  company_zip: z.string().trim().max(20).nullable().optional(),
  company_phone: z.string().trim().max(40).nullable().optional(),
  company_email: z.string().trim().email().max(254).or(z.literal("")).nullable().optional(),
  qualifier_name: z.string().trim().max(160).nullable().optional(),
  ccc_license_number: z.string().trim().max(64).nullable().optional(),
  qualifier_phone: z.string().trim().max(40).nullable().optional(),
  qualifier_email: z.string().trim().email().max(254).or(z.literal("")).nullable().optional(),
});

export const saveCompanyPermitSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => permitSettingsInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    if (data.company_name !== undefined) {
      const { error: companyError } = await db
        .from("crm_companies")
        .update({ name: data.company_name.trim() })
        .eq("id", companyId);
      if (companyError) throw new Error("Could not save company name.");
    }
    const values = {
      company_id: companyId,
      company_legal_name: data.company_legal_name?.trim() || null,
      company_address_line: data.company_address_line?.trim() || null,
      company_city: data.company_city?.trim() || null,
      company_state: data.company_state?.trim() || null,
      company_zip: data.company_zip?.trim() || null,
      company_phone: data.company_phone?.trim() || null,
      company_email: data.company_email?.trim() || null,
      qualifier_name: data.qualifier_name?.trim() || null,
      ccc_license_number: data.ccc_license_number?.trim() || null,
      qualifier_phone: data.qualifier_phone?.trim() || null,
      qualifier_email: data.qualifier_email?.trim() || null,
    };
    const { data: saved, error } = await db
      .from("crm_company_permit_settings")
      .upsert(values, { onConflict: "company_id" })
      .select("*")
      .single();
    if (error || !saved) throw new Error("Could not save company permit settings.");
    await recordPermitActivity(db, {
      companyId,
      leadId: null,
      body: "Company permit settings (company identity and qualifier of record) were updated.",
    });
    return saved;
  });

const jurisdictionInput = z.object({
  id: z.string().uuid().nullable().optional(),
  code: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9][a-z0-9-_]*$/, "Use a lowercase code with letters, numbers, dashes."),
  county: z.enum(["Miami-Dade", "Broward", "Monroe"]),
  municipality: z.string().trim().min(1).max(160),
  portal_name: z.string().trim().max(200).optional(),
  portal_url: z.string().url().max(2048).nullable().optional(),
  property_appraiser_url: z.string().url().max(2048).nullable().optional(),
  inspection_url: z.string().url().max(2048).nullable().optional(),
  noc_threshold_cents: z.number().int().nonnegative(),
  notes: z.string().max(5000).optional(),
});

/**
 * Create or update a company-specific jurisdiction record. Shared
 * (company_id NULL) jurisdiction records are seeded reference data and can
 * never be written through this function; a company override carries the
 * same code as the shared record it refines and wins in the UI.
 */
export const savePermitJurisdiction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => jurisdictionInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const values = {
      company_id: companyId,
      code: data.code,
      county: data.county,
      municipality: data.municipality,
      portal_name: data.portal_name ?? "",
      portal_url: data.portal_url ?? null,
      property_appraiser_url: data.property_appraiser_url ?? null,
      inspection_url: data.inspection_url ?? null,
      noc_threshold_cents: data.noc_threshold_cents,
      notes: data.notes ?? "",
      created_by: context.userId,
    };
    if (data.id) {
      const { data: saved, error } = await jurisdictionsTable(db)
        .update(values)
        .eq("id", data.id)
        .eq("company_id", companyId)
        .select("*")
        .maybeSingle();
      if (error) throw new Error("Could not update the jurisdiction record.");
      if (!saved)
        throw new Error("Jurisdiction record was not found among your company's records.");
      return saved;
    }
    const { data: saved, error } = await jurisdictionsTable(db).insert(values).select("*").single();
    if (error || !saved) throw new Error("Could not save the jurisdiction record.");
    return saved;
  });

export const deletePermitJurisdiction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({ id: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { error } = await jurisdictionsTable(db)
      .delete()
      .eq("id", data.id)
      .eq("company_id", companyId);
    if (error) throw new Error("Could not delete the jurisdiction record.");
    return { ok: true };
  });

export const deletePermitApplication = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({ id: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const application = await loadApplicationSummary(db, companyId, data.id);
    if (!application) throw new Error("Permit application was not found in your company.");
    const { error } = await db
      .from("roof_permit_applications")
      .delete()
      .eq("id", data.id)
      .eq("company_id", companyId);
    if (error) throw new Error("Could not delete this permit application.");
    const contact = await customerContactForJob(db, companyId, application.roof_job_id);
    await recordPermitActivity(db, {
      companyId,
      leadId: contact.leadId,
      body: `Permit application deleted: ${describePermit(application)}. Its inspections were removed with it; the audit history retains the deletion record.`,
    });
    await syncJobPermitStatus(db, companyId, application.roof_job_id);
    return { ok: true };
  });

export const deletePermitInspection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({ id: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { error } = await db
      .from("roof_permit_inspections")
      .delete()
      .eq("id", data.id)
      .eq("company_id", companyId);
    if (error) throw new Error("Could not delete this inspection.");
    return { ok: true };
  });

export const deleteRoofProductApproval = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({ id: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const { error } = await db
      .from("roof_product_approvals")
      .delete()
      .eq("id", data.id)
      .eq("company_id", companyId);
    if (error) throw new Error("Could not delete this product approval record.");
    return { ok: true };
  });

/**
 * Record a client-side permit event (packet generation, portal handoff) in
 * the append-only audit log. These actions change no permit table, so the
 * audit triggers cannot see them; this is the one deliberate application
 * write path into the log, and it accepts only the two event actions.
 */
export const recordPermitEvent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        application_id: z.string().uuid(),
        action: z.enum(["packet_generated", "portal_handoff"]),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { db, companyId } = await permitContext(context.userId);
    const application = await loadApplicationSummary(db, companyId, data.application_id);
    if (!application) throw new Error("Permit application was not found in your company.");
    const { error } = await insertPermitAuditRow(db, {
      company_id: companyId,
      actor_id: context.userId,
      entity_type: "roof_permit_applications",
      entity_id: data.application_id,
      action: data.action,
      before_data: null,
      after_data: { permit_number: application.permit_number ?? null },
    });
    if (error) throw new Error("Could not record the permit event.");
    const contact = await customerContactForJob(db, companyId, application.roof_job_id);
    await recordPermitActivity(db, {
      companyId,
      leadId: contact.leadId,
      body:
        data.action === "packet_generated"
          ? `Permit packet PDF generated for ${describePermit(application)}.`
          : `Portal handoff started for ${describePermit(application)}: packet downloaded and permit data copied for manual submission in the official portal.`,
    });
    return { recorded: true };
  });
