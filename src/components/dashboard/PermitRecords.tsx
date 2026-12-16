import { Fragment, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Bell,
  CalendarPlus,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { assemblePermitPacketPdf } from "@/lib/permit-packet";
import {
  assemblePermitDocumentsPackagePdf,
  createNailingAffidavitPdf,
  createNoticeOfCommencementPdf,
  nocDocumentStatus,
  AFFIDAVIT_DOCUMENT_STEPS,
  NOC_DOCUMENT_STEPS,
  PERMIT_DOCUMENT_FILE_NAMES,
  type AffidavitDocumentStatus,
  type PermitDocumentData,
} from "@/lib/permit-documents";
import { officialLinksFor } from "@/lib/permit-official-links";
import { catalogApprovalsForJob } from "@/lib/permit-catalog-approvals";
import { buildPermitPortalPayload } from "@/lib/permit-portal-payload";
import { measureDrawing, type RoofDrawing } from "@/lib/roof-geometry";
import { getPacketMissingInfo, getPermitReadiness } from "@/lib/permit-readiness";
import type { PermitMissingItem, PermitReadinessInput } from "@/lib/permit-readiness";
import {
  canTransitionPermitApplication,
  PERMIT_PIPELINE_STATUSES,
  PERMIT_STATUS_LABELS,
} from "@/lib/permitting-rules";
import type { PermitApplicationStatus } from "@/lib/permitting-rules";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  BROWARD_COUNTY_PROFILE,
  BROWARD_CORAL_SPRINGS_RESIDENTIAL_PROFILE,
  BROWARD_FORT_LAUDERDALE_ROOFING_PROFILE,
  BROWARD_MIRAMAR_RESIDENTIAL_ROOFING_PROFILE,
  BROWARD_WESTON_ROOFING_PROFILE,
  BROWARD_DAVIE_ROOFING_PROFILE,
  BROWARD_MARGATE_ROOFING_PROFILE,
  BROWARD_HALLANDALE_ROOFING_PROFILE,
  BROWARD_HOLLYWOOD_ROOFING_PROFILE,
  BROWARD_PEMBROKE_PINES_RESIDENTIAL_PROFILE,
  BROWARD_POMPANO_BEACH_ROOFING_PROFILE,
  BROWARD_SUNRISE_RESIDENTIAL_PROFILE,
  checklistSelectionForJurisdiction,
  getPermitChecklist,
  getPermitOfficialDocumentSources,
  MIAMI_DADE_UNINCORPORATED_PROFILE,
  MONROE_COUNTY_ROOFING_PROFILE,
  CITY_OF_MIAMI_RESIDENTIAL_ROOFING_PROFILE,
  CITY_OF_MIAMI_GARDENS_RESIDENTIAL_ROOFING_PROFILE,
  CITY_OF_MIAMI_GARDENS_COMMERCIAL_ROOFING_PROFILE,
} from "@/lib/permit-jurisdiction-checklists";
import type {
  PermitChecklistResult,
  PermitProjectKind,
  RoofingSystem,
} from "@/lib/permit-jurisdiction-checklists";
import { buildPermitDocumentPath, validatePermitDocument } from "@/lib/permit-document-validation";
import { supabase } from "@/integrations/supabase/client";
import { formatMeasurementAddress } from "@/lib/roof-address-display";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  buildPermitAutoFill,
  INSPECTION_TYPES,
  jobForProperty,
  latestProposalFor,
  matchPropertyByAddress,
  missingSourceNotes,
  parcelConfirmationKind,
  parcelConfirmationText,
  PERMIT_TYPES,
  selectOptionsWithLegacy,
  suggestJurisdiction,
  type AutoFillField,
  type PermitCustomerRecord,
  type PermitLeadRecord,
  type PermitPropertyRecord,
  type PermitProposalRecord,
} from "@/lib/permit-auto-fill";
import {
  createPermitApplication,
  createPermitInspection,
  deletePermitApplication,
  deletePermitInspection,
  deletePermitJurisdiction,
  deleteRoofProductApproval,
  findOrCreatePermitJob,
  getPermitWorkspace,
  recordPermitEvent,
  savePermitJurisdiction,
  updatePermitApplication,
  updatePermitInspection,
  recordPermitRejection,
  recordPermitDocumentUpload,
  markPermitNotificationRead,
  createRoofProductApproval,
  verifyRoofProductApproval,
  savePermitNocTracking,
  savePermitAffidavitTracking,
  saveCompanyPermitSettings,
} from "@/lib/permitting.functions";

import {
  assembliesForPermitSystem,
  assemblyUnderlaymentLabel,
  attachmentMethodForAssembly,
  attachmentMethodOptions,
  formatBomQtyRule,
  resolveAssemblyBom,
  underlaymentCatalogOptions,
  type AssemblyCatalogEntry,
  type RoofAssemblyRow,
} from "@/lib/roof-assemblies";

import { FolioLookup } from "./FolioLookup";
const inputClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const labelClass = "mb-1 block text-xs font-medium text-muted-foreground";

function localDateTime(value?: string | null) {
  if (!value) return "Not scheduled";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Invalid date"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function parseSavedPermitDetails(notes?: string | null) {
  const lines = (notes ?? "").split(/\r?\n/);
  const read = (prefix: string) =>
    lines
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length)
      .trim() ?? "";
  const rawSystem = read("Roofing system: ");
  const rawProject = read("Project type: ");
  const systems: RoofingSystem[] = [
    "low_slope",
    "asphalt_shingle",
    "tile",
    "metal",
    "wood_shake",
    "other",
  ];
  const projects: PermitProjectKind[] = [
    "reroof",
    "multifamily_reroof",
    "new_roof",
    "repair",
    "commercial_reroof",
    "unknown",
  ];
  return {
    roofingSystem: systems.includes(rawSystem as RoofingSystem)
      ? (rawSystem as RoofingSystem)
      : null,
    projectKind: projects.includes(rawProject as PermitProjectKind)
      ? (rawProject as PermitProjectKind)
      : null,
    propertyFolio: read("Property folio: ") || null,
    parcelAuthorityVerified: lines.some(
      (line) =>
        line.includes("User confirmed the folio") ||
        line.includes("User attested that the property"),
    ),
  };
}

/**
 * The generated database types predate the permitting-completion columns,
 * so application rows are widened here with the fields the server actually
 * returns (getPermitWorkspace selects *). Legacy records may still carry
 * folio / roof system only inside the old notes format; display code falls
 * back to parseSavedPermitDetails for those, but new writes always use the
 * real columns.
 */
type PermitApplication = Database["public"]["Tables"]["roof_permit_applications"]["Row"] & {
  assembly_id?: string | null;
  jurisdiction_id?: string | null;
  roof_system?: string | null;
  underlayment?: string | null;
  attachment_method?: string | null;
  folio_number?: string | null;
  legal_description?: string | null;
  parcel_source?: string | null;
  parcel_reviewed_at?: string | null;
  process_number?: string | null;
  contract_value_cents?: number | null;
  owner_name?: string | null;
  owner_email?: string | null;
  owner_phone?: string | null;
  owner_mailing_address?: string | null;
  corrections_note?: string | null;
};

interface PermitJurisdictionRecord {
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
}

const DB_ROOF_SYSTEMS = ["metal", "tile", "shingle", "tpo", "flat", "other"] as const;
type DbRoofSystem = (typeof DB_ROOF_SYSTEMS)[number];

/** Checklist vocabulary (permit-jurisdiction-checklists) → stored roof_system enum. */
function dbRoofSystemFromChecklist(system: RoofingSystem): DbRoofSystem {
  switch (system) {
    case "metal":
      return "metal";
    case "tile":
      return "tile";
    case "asphalt_shingle":
      return "shingle";
    case "low_slope":
      return "flat";
    default:
      return "other";
  }
}

/** Stored roof_system enum → checklist vocabulary, for packets and payloads. */
function checklistSystemFromDb(system?: string | null): RoofingSystem | null {
  switch (system) {
    case "metal":
      return "metal";
    case "tile":
      return "tile";
    case "shingle":
      return "asphalt_shingle";
    case "flat":
    case "tpo":
      return "low_slope";
    case "other":
      return "other";
    default:
      return null;
  }
}

function dollarsToCents(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null;
}

function centsToDollars(cents?: number | null): string {
  return cents == null ? "" : String(cents / 100);
}

interface EditDraft {
  jurisdiction_name: string;
  jurisdiction_id: string;
  permit_type: string;
  permit_number: string;
  process_number: string;
  fee_dollars: string;
  roof_system: string;
  underlayment: string;
  attachment_method: string;
  contract_value_dollars: string;
  owner_name: string;
  owner_email: string;
  owner_phone: string;
  owner_mailing_address: string;
  folio_number: string;
  legal_description: string;
  expires_at: string;
  corrections_note: string;
  notes: string;
}

const emptyEditDraft: EditDraft = {
  jurisdiction_name: "",
  jurisdiction_id: "",
  permit_type: "",
  permit_number: "",
  process_number: "",
  fee_dollars: "",
  roof_system: "",
  underlayment: "",
  attachment_method: "",
  contract_value_dollars: "",
  owner_name: "",
  owner_email: "",
  owner_phone: "",
  owner_mailing_address: "",
  folio_number: "",
  legal_description: "",
  expires_at: "",
  corrections_note: "",
  notes: "",
};

/** One labelled text/number/date input bound to an EditDraft field. */
function EditTextField({
  field,
  label,
  type,
  maxLength,
  draft,
  onChange,
}: {
  field: keyof EditDraft;
  label: string;
  type: string;
  maxLength?: number | undefined;
  draft: EditDraft;
  onChange: (field: keyof EditDraft, value: string) => void;
}) {
  return (
    <div>
      <label className={labelClass}>{label}</label>
      <Input
        type={type}
        {...(type === "number" ? { min: "0", step: "0.01" } : {})}
        value={draft[field] ?? ""}
        onChange={(event) => onChange(field, event.target.value)}
        {...(maxLength ? { maxLength } : {})}
      />
    </div>
  );
}

const NOC_DEFAULT_BASIS =
  "The direct contract is over the $5,000 Notice of Commencement screening threshold (Fla. Stat. 713.135(1)(e)). An NOC must be recorded under Fla. Stat. 713.13.";
const NOC_DEFAULT_SOURCE_URL = "https://www.flsenate.gov/Laws/Statutes/2026/713.13";

/** Read one field from a JSONB audit snapshot, narrowing the Json union. */
function auditDataField(data: Json | null, key: string): unknown {
  if (data && typeof data === "object" && !Array.isArray(data)) return data[key];
  return undefined;
}

function auditSummary(entry: {
  action: string;
  before_data: Json | null;
  after_data: Json | null;
}): string {
  const label = (status: unknown) =>
    typeof status === "string" && status in PERMIT_STATUS_LABELS
      ? PERMIT_STATUS_LABELS[status as PermitApplicationStatus]
      : String(status ?? "");
  if (entry.action === "INSERT") return "Record created";
  if (entry.action === "DELETE") return "Record deleted";
  if (entry.action === "packet_generated") return "Permit packet PDF generated";
  if (entry.action === "portal_handoff")
    return "Portal handoff — packet downloaded and data copied, to be submitted by hand in the official portal";
  if (entry.action === "document_uploaded")
    return `Document uploaded: ${String(auditDataField(entry.after_data, "file_name") ?? "file")}`;
  if (entry.action === "UPDATE") {
    const before = auditDataField(entry.before_data, "application_status");
    const after = auditDataField(entry.after_data, "application_status");
    if (before && after && before !== after)
      return `Status changed: ${label(before)} → ${label(after)}`;
    return "Record updated";
  }
  return entry.action.replaceAll("_", " ");
}

export function PermitRecords() {
  const queryClient = useQueryClient();
  const workspace = useQuery({
    queryKey: ["permit-workspace"],
    queryFn: () => getPermitWorkspace(),
  });
  const [jobId, setJobId] = useState("");
  const [propertyAddress, setPropertyAddress] = useState("");
  const [permitTypeOther, setPermitTypeOther] = useState("");
  const [inspectionTypeOther, setInspectionTypeOther] = useState("");
  const [autoFillNotes, setAutoFillNotes] = useState<Partial<Record<AutoFillField, string>>>({});
  const [contractValueNote, setContractValueNote] = useState("");
  const [missingNotes, setMissingNotes] = useState<Partial<Record<AutoFillField, string>>>({});
  const [missingContractValueNote, setMissingContractValueNote] = useState("");
  // Once the user changes any jurisdiction control by hand, their choice
  // wins: the address-city suggestion is then only offered, never applied.
  const [jurisdictionTouched, setJurisdictionTouched] = useState(false);
  const autoAppliedSuggestionRef = useRef<string | null>(null);
  const [jurisdiction, setJurisdiction] = useState("Miami-Dade County — unincorporated area");
  const [jurisdictionProfileId, setJurisdictionProfileId] = useState(
    MIAMI_DADE_UNINCORPORATED_PROFILE.id,
  );
  const [propertyFolio, setPropertyFolio] = useState("");
  const [parcelAuthorityVerified, setParcelAuthorityVerified] = useState(false);
  const [roofingSystem, setRoofingSystem] = useState<RoofingSystem>("metal");
  const [assemblyId, setAssemblyId] = useState("");
  const [projectKind, setProjectKind] = useState<PermitProjectKind>("reroof");
  const [permitType, setPermitType] = useState("Roof replacement");
  const [permitFee, setPermitFee] = useState("");
  const [applicationNotes, setApplicationNotes] = useState("");
  const [applicationId, setApplicationId] = useState("");
  const [inspectionType, setInspectionType] = useState("Dry-In / Tin-Cap");
  const [inspectionNotes, setInspectionNotes] = useState("");
  const [scheduleDates, setScheduleDates] = useState<Record<string, string>>({});
  const [issuanceDates, setIssuanceDates] = useState<Record<string, string>>({});
  const [permitNumbers, setPermitNumbers] = useState<Record<string, string>>({});
  const [expiryDates, setExpiryDates] = useState<Record<string, string>>({});
  const [inspectionConfirmations, setInspectionConfirmations] = useState<Record<string, string>>(
    {},
  );
  const [rejectionReasons, setRejectionReasons] = useState<Record<string, string>>({});
  const [permitFiles, setPermitFiles] = useState<Record<string, { name: string; path: string }[]>>(
    {},
  );
  const [fileBusy, setFileBusy] = useState<Record<string, boolean>>({});
  const [approvalApplicationId, setApprovalApplicationId] = useState("");
  const [approvalKind, setApprovalKind] = useState<
    "miami_dade_noa" | "florida_product_approval" | "ul_listing" | "fire_directory"
  >("miami_dade_noa");
  const [approvalNumber, setApprovalNumber] = useState("");
  const [approvalManufacturer, setApprovalManufacturer] = useState("");
  const [approvalProductName, setApprovalProductName] = useState("");
  const [approvalExpiry, setApprovalExpiry] = useState("");
  const [approvalHvhz, setApprovalHvhz] = useState<"yes" | "no" | "unknown">("unknown");
  const [approvalSourceUrl, setApprovalSourceUrl] = useState("");
  const [approvalCodeEdition, setApprovalCodeEdition] = useState<
    "2023_8th" | "2026_9th" | "legacy" | "unknown"
  >("unknown");
  const [approvalCodeEditionSource, setApprovalCodeEditionSource] = useState("");
  const [approvalCodeEditionNotes, setApprovalCodeEditionNotes] = useState("");
  const [nocApplicationId, setNocApplicationId] = useState("");
  const [nocAssessment, setNocAssessment] = useState<"not_assessed" | "required" | "not_required">(
    "not_assessed",
  );
  const [nocRecording, setNocRecording] = useState<"not_started" | "draft" | "recorded">(
    "not_started",
  );
  const [nocContractValue, setNocContractValue] = useState("");
  const [nocThreshold, setNocThreshold] = useState("5000");
  const [nocBasis, setNocBasis] = useState("");
  const [nocSourceUrl, setNocSourceUrl] = useState("");
  const [nocCounty, setNocCounty] = useState("");
  const [nocInstrument, setNocInstrument] = useState("");
  const [nocRecordedOn, setNocRecordedOn] = useState("");
  const [nocClerkUrl, setNocClerkUrl] = useState("");
  const [nocNotes, setNocNotes] = useState("");
  const [nocPaperDates, setNocPaperDates] = useState<
    Record<string, { signed_on: string; notarized_on: string }>
  >({});
  const [affidavitDrafts, setAffidavitDrafts] = useState<
    Record<
      string,
      { status: AffidavitDocumentStatus; signed_on: string; notarized_on: string; filed_on: string }
    >
  >({});
  const [packageBusy, setPackageBusy] = useState<Record<string, boolean>>({});
  const [qualifierSettings, setQualifierSettings] = useState({
    company_name: "",
    company_legal_name: "",
    company_address_line: "",
    company_city: "",
    company_state: "",
    company_zip: "",
    company_phone: "",
    company_email: "",
    qualifier_name: "",
    ccc_license_number: "",
    qualifier_phone: "",
    qualifier_email: "",
  });
  const [qualifierSettingsTouched, setQualifierSettingsTouched] = useState<Record<string, boolean>>(
    {},
  );
  // New-application detail fields (stored in the real columns).
  const [jurisdictionRecordId, setJurisdictionRecordId] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("");
  const [ownerMailingAddress, setOwnerMailingAddress] = useState("");
  const [legalDescription, setLegalDescription] = useState("");
  const [underlayment, setUnderlayment] = useState("");
  const [attachmentMethod, setAttachmentMethod] = useState("");
  const [contractValue, setContractValue] = useState("");
  const [processNumber, setProcessNumber] = useState("");
  // Per-application detail expansion, edit form, and status-action state.
  const [expandedId, setExpandedId] = useState("");
  const [deleteConfirmId, setDeleteConfirmId] = useState("");
  const [cancelConfirmId, setCancelConfirmId] = useState("");
  const [deleteJurisdictionConfirmId, setDeleteJurisdictionConfirmId] = useState("");
  // Jurisdiction records browser: one record at a time, found by search.
  const [jurisdictionBrowseId, setJurisdictionBrowseId] = useState("");
  const [jurisdictionSearch, setJurisdictionSearch] = useState("");
  const [deleteApprovalConfirmId, setDeleteApprovalConfirmId] = useState("");
  const [deleteInspectionConfirmId, setDeleteInspectionConfirmId] = useState("");
  const [editingId, setEditingId] = useState("");
  const [editDraft, setEditDraft] = useState<EditDraft>(emptyEditDraft);
  const [editPermitTypeOther, setEditPermitTypeOther] = useState("");
  const [readyConfirmId, setReadyConfirmId] = useState("");
  const [correctionNotes, setCorrectionNotes] = useState<Record<string, string>>({});
  // Jurisdiction manager form (company overrides only).
  const [jurisdictionDraft, setJurisdictionDraft] = useState({
    id: "",
    code: "",
    county: "Miami-Dade",
    municipality: "",
    portal_name: "",
    portal_url: "",
    property_appraiser_url: "",
    inspection_url: "",
    noc_threshold_dollars: "5000",
    notes: "",
  });

  // Every permit mutation awaits this so the register, the detail panel, and
  // the Permitting overview counts (a second observer of the same query in
  // Permitting.tsx) reflect the change immediately. Invalidation alone only
  // refetches *active* observers; the explicit refetch with type "all" also
  // refreshes observers that are mounted but momentarily inactive, which is
  // what left the UI showing the pre-action status until a manual reload.
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["permit-workspace"] });
    await queryClient.refetchQueries({ queryKey: ["permit-workspace"], type: "all" });
  };
  const saveQualifierSettings = useMutation({
    mutationFn: () => {
      const saved = workspace.data?.permitSettings;
      const pick = (field: keyof typeof qualifierSettings) =>
        qualifierSettingsTouched[field] ? qualifierSettings[field] : (saved?.[field] ?? "");
      return saveCompanyPermitSettings({
        data: {
          // The company's OWN saved name (the workspace payload
          // carries it); never a platform default (white-label
          // sweep). Empty stays unset — the server skips the rename.
          company_name: pick("company_name") || saved?.company_name || undefined,
          company_legal_name: pick("company_legal_name"),
          company_address_line: pick("company_address_line"),
          company_city: pick("company_city"),
          company_state: pick("company_state"),
          company_zip: pick("company_zip"),
          company_phone: pick("company_phone"),
          company_email: pick("company_email"),
          qualifier_name: pick("qualifier_name"),
          ccc_license_number: pick("ccc_license_number"),
          qualifier_phone: pick("qualifier_phone"),
          qualifier_email: pick("qualifier_email"),
        },
      });
    },
    onSuccess: async () => {
      setQualifierSettingsTouched({});
      setQualifierSettings({
        company_name: "",
        company_legal_name: "",
        company_address_line: "",
        company_city: "",
        company_state: "",
        company_zip: "",
        company_phone: "",
        company_email: "",
        qualifier_name: "",
        ccc_license_number: "",
        qualifier_phone: "",
        qualifier_email: "",
      });
      toast.success("Company permit profile saved.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save company permit settings."),
  });
  const markNotificationRead = useMutation({
    mutationFn: (id: string) => markPermitNotificationRead({ data: { id } }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message || "Could not mark notification as read."),
  });
  const findOrCreateJob = useMutation({
    mutationFn: (propertyId: string) =>
      findOrCreatePermitJob({ data: { property_id: propertyId } }),
  });
  const effectivePermitType = permitType === "Other" ? permitTypeOther.trim() : permitType;
  const createApplication = useMutation({
    mutationFn: (resolvedJobId: string) =>
      createPermitApplication({
        data: {
          roof_job_id: resolvedJobId,
          jurisdiction_name: jurisdiction,
          jurisdiction_code: jurisdictionProfileId,
          jurisdiction_id: jurisdictionRecordId || null,
          permit_type: effectivePermitType,
          application_status: "draft",
          portal_url:
            jurisdictions.find((record) => record.id === jurisdictionRecordId)?.portal_url ?? null,
          fee_cents: permitFee.trim() ? Math.round(Number(permitFee) * 100) : null,
          roof_system: dbRoofSystemFromChecklist(roofingSystem),
          underlayment: underlayment.trim() || null,
          attachment_method: attachmentMethod.trim() || null,
          contract_value_cents: dollarsToCents(contractValue),
          owner_name: ownerName.trim() || null,
          owner_email: ownerEmail.trim() || null,
          owner_phone: ownerPhone.trim() || null,
          owner_mailing_address: ownerMailingAddress.trim() || null,
          folio_number: propertyFolio.trim() || null,
          legal_description: legalDescription.trim() || null,
          parcel_source:
            propertyFolio.trim() && parcelAuthorityVerified
              ? "Staff-confirmed against official property records"
              : null,
          parcel_reviewed_at:
            propertyFolio.trim() && parcelAuthorityVerified ? new Date().toISOString() : null,
          process_number: processNumber.trim() || null,
          assembly_id: assemblyId || null,
          notes: [
            `Project type: ${projectKind}`,
            parcelAuthorityVerified
              ? confirmationKind === "folio_prefix"
                ? "User checked the property record and confirmed the folio starts with 30 and the address is in unincorporated Miami-Dade."
                : `User confirmed the property is within ${jurisdiction}. Check it against the official parcel record; this is not city approval.`
              : "",
            applicationNotes.trim(),
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      }),
    onSuccess: async () => {
      toast.success("Permit application draft saved.");
      setPermitFee("");
      setApplicationNotes("");
      setOwnerName("");
      setOwnerEmail("");
      setOwnerPhone("");
      setOwnerMailingAddress("");
      setLegalDescription("");
      setUnderlayment("");
      setAttachmentMethod("");
      setContractValue("");
      setProcessNumber("");
      setAssemblyId("");
      setParcelAuthorityVerified(false);
      setPropertyAddress("");
      setPermitTypeOther("");
      setAutoFillNotes({});
      setContractValueNote("");
      setMissingNotes({});
      setMissingContractValueNote("");
      setJurisdictionTouched(false);
      autoAppliedSuggestionRef.current = null;
      setJobId("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save permit application."),
  });

  /** Save the draft: use the selected/matched job, or create one for the matched property first. */
  const submitCreateApplication = async () => {
    if (jobId) {
      createApplication.mutate(jobId);
      return;
    }
    if (matchedProperty) {
      try {
        const result = await findOrCreateJob.mutateAsync(matchedProperty.id);
        createApplication.mutate(result.job.id);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Could not create a job for this property.",
        );
      }
    }
  };
  const createProductApproval = useMutation({
    mutationFn: () =>
      createRoofProductApproval({
        data: {
          permit_application_id: approvalApplicationId,
          approval_kind: approvalKind,
          approval_number: approvalNumber,
          manufacturer: approvalManufacturer,
          product_name: approvalProductName,
          expires_on: approvalExpiry || null,
          hvhz_status: approvalHvhz,
          source_url: approvalSourceUrl.trim() || null,
          code_edition: approvalCodeEdition,
          code_edition_source_url: approvalCodeEditionSource.trim() || null,
          code_edition_notes: approvalCodeEditionNotes,
        },
      }),
    onSuccess: async () => {
      setApprovalNumber("");
      setApprovalManufacturer("");
      setApprovalProductName("");
      setApprovalExpiry("");
      setApprovalSourceUrl("");
      setApprovalCodeEdition("unknown");
      setApprovalCodeEditionSource("");
      setApprovalCodeEditionNotes("");
      toast.success(
        "Product approval saved as not verified. Check it with the office that issued it before you mark it verified.",
      );
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save product approval."),
  });
  const verifyProductApproval = useMutation({
    mutationFn: (id: string) => verifyRoofProductApproval({ data: { id } }),
    onSuccess: async () => {
      toast.success("Approval verification recorded.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not verify approval."),
  });
  const saveNoc = useMutation({
    mutationFn: () =>
      savePermitNocTracking({
        data: {
          permit_application_id: nocApplicationId,
          assessment_status: nocAssessment,
          recording_status: nocRecording,
          contract_value_cents: nocContractValue.trim()
            ? Math.round(Number(nocContractValue) * 100)
            : null,
          threshold_amount_cents: nocThreshold.trim()
            ? Math.round(Number(nocThreshold) * 100)
            : null,
          assessment_basis: nocBasis,
          threshold_source_url: nocSourceUrl.trim() || null,
          recording_county: nocCounty,
          instrument_number: nocInstrument.trim() || null,
          recorded_on: nocRecordedOn || null,
          clerk_receipt_url: nocClerkUrl.trim() || null,
          notes: nocNotes,
        },
      }),
    onSuccess: async () => {
      toast.success(
        "Notice of Commencement tracking saved. Whether an NOC is required is still your call to confirm — the CRM does not decide it.",
      );
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save NOC tracking."),
  });
  const saveAffidavit = useMutation({
    mutationFn: (variables: {
      applicationId: string;
      status: AffidavitDocumentStatus;
      signed_on: string;
      notarized_on: string;
      filed_on: string;
      notes: string;
    }) =>
      savePermitAffidavitTracking({
        data: {
          permit_application_id: variables.applicationId,
          status: variables.status,
          signed_on: variables.signed_on || null,
          notarized_on: variables.notarized_on || null,
          filed_on: variables.filed_on || null,
          notes: variables.notes,
        },
      }),
    onSuccess: async () => {
      toast.success("Nailing affidavit status saved.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save affidavit status."),
  });
  const saveNocPaperDates = useMutation({
    mutationFn: (variables: {
      applicationId: string;
      signed_on: string;
      notarized_on: string;
      existing?: {
        assessment_status: string;
        recording_status: string;
        contract_value_cents: number | null;
        threshold_amount_cents: number | null;
        assessment_basis: string;
        threshold_source_url: string | null;
        recording_county: string;
        instrument_number: string | null;
        recorded_on: string | null;
        clerk_receipt_url: string | null;
        notes: string;
      };
    }) => {
      const existing = variables.existing;
      return savePermitNocTracking({
        data: {
          permit_application_id: variables.applicationId,
          assessment_status:
            (existing?.assessment_status as "not_assessed" | "required" | "not_required") ??
            "not_assessed",
          recording_status:
            (existing?.recording_status as "not_started" | "draft" | "recorded") ?? "not_started",
          contract_value_cents: existing?.contract_value_cents ?? null,
          threshold_amount_cents: existing?.threshold_amount_cents ?? null,
          assessment_basis: existing?.assessment_basis ?? "",
          threshold_source_url: existing?.threshold_source_url ?? null,
          recording_county: existing?.recording_county ?? "",
          instrument_number: existing?.instrument_number ?? null,
          recorded_on: existing?.recorded_on ?? null,
          clerk_receipt_url: existing?.clerk_receipt_url ?? null,
          notes: existing?.notes ?? "",
          signed_on: variables.signed_on || null,
          notarized_on: variables.notarized_on || null,
        },
      });
    },
    onSuccess: async () => {
      toast.success("NOC signing dates saved.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save NOC signing dates."),
  });
  const createInspection = useMutation({
    mutationFn: () =>
      createPermitInspection({
        data: {
          application_id: applicationId,
          inspection_type: inspectionType === "Other" ? inspectionTypeOther.trim() : inspectionType,
          scheduling_status: "requested",
          notes: inspectionNotes,
        },
      }),
    onSuccess: async () => {
      toast.success("Inspection request recorded. The city has not confirmed it.");
      setInspectionNotes("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save inspection."),
  });
  const notifications = workspace.data?.notifications ?? [];
  const applications = (workspace.data?.applications ?? []) as PermitApplication[];
  const inspections = workspace.data?.inspections ?? [];
  const approvals = workspace.data?.approvals ?? [];
  const nocTracking = workspace.data?.nocTracking ?? [];
  const affidavitTracking = workspace.data?.affidavitTracking ?? [];
  const materialCatalog = workspace.data?.materialCatalog ?? [];
  const jobs = workspace.data?.jobs ?? [];
  // The auto-fill collections ride the same workspace payload; they are
  // read through this typed view so the form's sourcing logic stays
  // type-checked where the server-fn payload type is not inferred.
  const workspaceExtras = workspace.data as
    | {
        properties?: PermitPropertyRecord[];
        customers?: PermitCustomerRecord[];
        leads?: PermitLeadRecord[];
        proposals?: PermitProposalRecord[];
        roofDrawings?: Array<{ id: string; property_id: string; geometry: unknown }>;
      }
    | undefined;
  const properties = workspaceExtras?.properties ?? [];
  const customers = workspaceExtras?.customers ?? [];
  const leads = workspaceExtras?.leads ?? [];
  const proposals = workspaceExtras?.proposals ?? [];
  const jurisdictions = (workspace.data?.jurisdictions ?? []) as PermitJurisdictionRecord[];

  // Jurisdiction records browser + override-form pickers (Fredy,
  // 2026-12-06): the records are browsed one at a time through a
  // searchable picker instead of a page-long list, and the override
  // form's code / municipality / portal name are picked from the records
  // that already exist — picking one fills the rest of the form from
  // that record, so an override only changes what differs.
  const browsedJurisdiction =
    jurisdictions.find((record) => record.id === jurisdictionBrowseId) ?? null;
  const jurisdictionSearchNeedle = jurisdictionSearch.trim().toLowerCase();
  const jurisdictionBrowseOptions = jurisdictions.filter(
    (record) =>
      !jurisdictionSearchNeedle ||
      [record.municipality, record.county, record.code, record.portal_name]
        .join(" ")
        .toLowerCase()
        .includes(jurisdictionSearchNeedle) ||
      record.id === jurisdictionBrowseId,
  );
  const jurisdictionCodeOptions = [...new Set(jurisdictions.map((record) => record.code))].sort(
    (a, b) => a.localeCompare(b),
  );
  const jurisdictionMunicipalityOptions = [
    ...new Set(jurisdictions.map((record) => record.municipality)),
  ].sort((a, b) => a.localeCompare(b));
  const jurisdictionPortalNameOptions = [
    ...new Set(jurisdictions.map((record) => record.portal_name).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));
  const jurisdictionRecordForCode = (code: string) =>
    jurisdictions.find((record) => record.code === code) ?? null;
  /** Fill the override draft from a record: everything already known
   *  about the jurisdiction arrives on its own; the user then only
   *  changes what is different for their company. */
  const applyJurisdictionBase = (record: PermitJurisdictionRecord) => {
    setJurisdictionDraft((current) => ({
      ...current,
      code: record.code,
      county: record.county,
      municipality: record.municipality,
      portal_name: record.portal_name,
      portal_url: record.portal_url ?? "",
      property_appraiser_url: record.property_appraiser_url ?? "",
      inspection_url: record.inspection_url ?? "",
      noc_threshold_dollars: String(record.noc_threshold_cents / 100),
      notes: record.notes ?? "",
    }));
  };

  // Address-first intake: the typed address matches a company property,
  // whose job (when one exists) is auto-selected below; when the property
  // has no job yet, one is created for it on save.
  const matchedProperty = propertyAddress.trim()
    ? matchPropertyByAddress(properties, propertyAddress)
    : null;
  const matchedJob = jobForProperty(jobs, matchedProperty?.id);
  const selectedJob =
    jobs.find((job: { id: string; property_id?: string | null }) => job.id === jobId) ?? null;
  const effectiveProperty =
    matchedProperty ??
    properties.find((property) => property.id === selectedJob?.property_id) ??
    null;
  const jurisdictionSuggestion =
    propertyAddress.trim().length >= 5
      ? suggestJurisdiction({
          address: propertyAddress,
          folio: propertyFolio,
          jurisdictions,
        })
      : null;

  const selectedJurisdictionRecord =
    jurisdictions.find((record) => record.id === jurisdictionRecordId) ?? null;
  const selectedChecklistSelection = selectedJurisdictionRecord
    ? checklistSelectionForJurisdiction(selectedJurisdictionRecord)
    : null;
  // The checklist on screen is the county fallback for the selected
  // jurisdiction when that jurisdiction has no researched profile of its
  // own and the county list is what is actually selected. The checklist
  // card says so at its head instead of presenting the county list as
  // the jurisdiction's own.
  const checklistFallbackRecord =
    selectedChecklistSelection &&
    !selectedChecklistSelection.hasOwnProfile &&
    jurisdictionProfileId === selectedChecklistSelection.profileId
      ? selectedJurisdictionRecord
      : null;

  // The parcel confirmation speaks for the jurisdiction actually
  // selected: the folio-starts-with-30 wording belongs only to
  // unincorporated Miami-Dade, never to a city folio.
  const confirmationInput = {
    jurisdictionLabel: selectedJurisdictionRecord
      ? `${selectedJurisdictionRecord.municipality}, ${selectedJurisdictionRecord.county} County`
      : jurisdiction,
    municipality: selectedJurisdictionRecord?.municipality ?? null,
    county: selectedJurisdictionRecord?.county ?? null,
    profileUnincorporated:
      jurisdictionProfileId === MIAMI_DADE_UNINCORPORATED_PROFILE.id ||
      jurisdictionProfileId === MONROE_COUNTY_ROOFING_PROFILE.id,
    profileId: jurisdictionProfileId,
  };
  const confirmationKind = parcelConfirmationKind(confirmationInput);
  const confirmationText = parcelConfirmationText(confirmationInput);

  /**
   * Point the form at a jurisdiction record: its name, and the checklist
   * that belongs to it — its own researched profile when one exists, the
   * county list (labelled as a fallback in the checklist card) when not.
   * Changing the jurisdiction also clears the parcel confirmation, which
   * attests to the previously selected jurisdiction's facts.
   */
  const applyJurisdictionRecord = (record: {
    id: string;
    municipality: string;
    county: string;
    code?: string | null;
  }) => {
    setJurisdictionRecordId(record.id);
    setJurisdiction(`${record.municipality}, ${record.county} County`);
    setJurisdictionProfileId(checklistSelectionForJurisdiction(record).profileId);
    setParcelAuthorityVerified(false);
  };

  // When the typed address's city matches a jurisdiction record, the form
  // starts from that suggestion: the unincorporated default must not sit
  // on screen presenting itself as a city property's jurisdiction. Once
  // the user touches any jurisdiction control, this stops applying.
  const citySuggestionRecordId =
    jurisdictionSuggestion?.basis === "city" ? (jurisdictionSuggestion.record?.id ?? null) : null;
  useEffect(() => {
    if (!citySuggestionRecordId || jurisdictionTouched) return;
    if (autoAppliedSuggestionRef.current === citySuggestionRecordId) return;
    const record = jurisdictions.find((item) => item.id === citySuggestionRecordId);
    if (!record) return;
    autoAppliedSuggestionRef.current = citySuggestionRecordId;
    applyJurisdictionRecord(record);
    // Runs when a new city suggestion appears; the record list is read at
    // that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [citySuggestionRecordId, jurisdictionTouched]);

  /** Measured squares / pitch from the saved drawing for a property, if any. */
  const measurementForProperty = (propertyId?: string | null) => {
    if (!propertyId) return null;
    const drawingsForProperty =
      workspaceExtras?.roofDrawings?.filter((drawing) => drawing.property_id === propertyId) ?? [];
    const jobDrawingId = jobs.find(
      (job: { property_id?: string | null; drawing_id?: string | null }) =>
        job.property_id === propertyId,
    )?.drawing_id;
    const row =
      drawingsForProperty.find((drawing) => drawing.id === jobDrawingId) ?? drawingsForProperty[0];
    if (!row?.geometry) return null;
    try {
      const measured = measureDrawing(row.geometry as unknown as RoofDrawing);
      const pitches = measured.planes.map((plane) => plane.pitch).filter((pitch) => pitch > 0);
      return {
        squares: measured.squares,
        areaSqFt: measured.area,
        maxPitch: pitches.length ? Math.max(...pitches) : 0,
      };
    } catch {
      return null;
    }
  };
  const selectedMeasurement = measurementForProperty(effectiveProperty?.id);

  // Auto-select the matched property's job and auto-fill EMPTY fields
  // from the linked records whenever the address match changes. Filled
  // fields are never overwritten, and every fill carries its source note.
  const autoFillKey = matchedProperty?.id ?? "";
  useEffect(() => {
    if (!autoFillKey) {
      setMissingNotes({});
      setMissingContractValueNote("");
      return;
    }
    const property = matchedProperty;
    if (!property) return;
    if (matchedJob && jobId !== matchedJob.id) setJobId(matchedJob.id);
    const customer =
      customers.find((item) => item.id === property.customer_id) ??
      (matchedJob?.lead_id
        ? customers.find((item) => item.source_lead_id === matchedJob.lead_id)
        : undefined);
    const lead =
      (matchedJob?.lead_id ? leads.find((item) => item.id === matchedJob.lead_id) : undefined) ??
      (customer?.source_lead_id
        ? leads.find((item) => item.id === customer.source_lead_id)
        : undefined) ??
      (customer ? leads.find((item) => item.customer_id === customer.id) : undefined);
    const fill = buildPermitAutoFill({
      property,
      customer: customer ?? null,
      lead: lead ?? null,
      proposal: latestProposalFor(proposals, {
        leadId: lead?.id ?? matchedJob?.lead_id,
        propertyId: property.id,
      }),
      job: matchedJob,
    });
    const notes: Partial<Record<AutoFillField, string>> = {};
    if (fill.ownerName && !ownerName.trim()) {
      setOwnerName(fill.ownerName.value);
      notes.ownerName = fill.ownerName.source;
    }
    if (fill.ownerEmail && !ownerEmail.trim()) {
      setOwnerEmail(fill.ownerEmail.value);
      notes.ownerEmail = fill.ownerEmail.source;
    }
    if (fill.ownerPhone && !ownerPhone.trim()) {
      setOwnerPhone(fill.ownerPhone.value);
      notes.ownerPhone = fill.ownerPhone.source;
    }
    if (fill.ownerMailingAddress && !ownerMailingAddress.trim()) {
      setOwnerMailingAddress(fill.ownerMailingAddress.value);
      notes.ownerMailingAddress = fill.ownerMailingAddress.source;
    }
    if (Object.keys(notes).length) setAutoFillNotes((current) => ({ ...current, ...notes }));
    if (fill.contractValueCents && !contractValue.trim()) {
      setContractValue(String(fill.contractValueCents.value / 100));
      setContractValueNote(fill.contractValueCents.source);
    }
    // Fields with no source on file get a plain "nothing on file" note so
    // the blank reads as missing data, not a broken form.
    const missing = missingSourceNotes(fill);
    setMissingNotes(missing.fields);
    setMissingContractValueNote(missing.contractValue ?? "");
    // Runs only when the matched property changes; field values are read
    // at that moment so in-progress typing is never overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFillKey]);
  const auditEntries = workspace.data?.auditEntries ?? [];
  const permitSettings = workspace.data?.permitSettings;

  const jurisdictionRecordFor = (application: PermitApplication) =>
    jurisdictions.find((record) => record.id === application.jurisdiction_id) ??
    jurisdictions.find(
      (record) =>
        application.jurisdiction_code != null && record.code === application.jurisdiction_code,
    );

  /** Portal URL resolution: application → jurisdiction record → none. */
  const portalUrlFor = (application: PermitApplication): string =>
    application.portal_url?.trim() || jurisdictionRecordFor(application)?.portal_url?.trim() || "";

  /** The documents package counts as generated once one of its files was
   * uploaded for this application (the upload audit entries are evidence). */
  const packageGeneratedFor = (application: PermitApplication): boolean =>
    auditEntries.some((entry) => {
      if (
        entry.entity_type !== "roof_permit_applications" ||
        entry.entity_id !== application.id ||
        entry.action !== "document_uploaded"
      )
        return false;
      // The uploaded file name comes from the audit snapshot; read it
      // through auditDataField so the Json union is narrowed first.
      const fileName = auditDataField(entry.after_data, "file_name");
      return (
        typeof fileName === "string" &&
        (Object.values(PERMIT_DOCUMENT_FILE_NAMES) as string[]).includes(fileName)
      );
    });

  const nocRowFor = (application: PermitApplication) =>
    nocTracking.find((item) => item.permit_application_id === application.id);

  /** signed_on / notarized_on postdate the generated DB types; read them
   * through this widened view of the NOC row. */
  const nocPaperDatesOf = (
    noc: { signed_on?: string | null; notarized_on?: string | null } | undefined,
  ) => ({
    signed_on: noc?.signed_on ?? null,
    notarized_on: noc?.notarized_on ?? null,
  });

  const nocStatusFor = (application: PermitApplication) => {
    const noc = nocRowFor(application);
    return nocDocumentStatus(
      noc ? { recording_status: noc.recording_status, ...nocPaperDatesOf(noc) } : null,
      packageGeneratedFor(application),
    );
  };

  const affidavitRowFor = (application: PermitApplication) =>
    affidavitTracking.find((item) => item.permit_application_id === application.id);

  const affidavitStatusFor = (application: PermitApplication): AffidavitDocumentStatus =>
    (affidavitRowFor(application)?.status as AffidavitDocumentStatus | undefined) ?? "not_prepared";

  const catalogApprovalsFor = (application: PermitApplication) => {
    const legacy = parseSavedPermitDetails(application.notes);
    // When the permit names an assembly, its bill of materials references
    // catalog rows by id — those rows' approval references win over the
    // system + underlayment text match.
    const assemblyRows = (workspace.data?.assemblies ?? []) as unknown as Array<{
      id: string;
      items?: Array<{ catalog_id?: string | null }>;
    }>;
    const assembly = application.assembly_id
      ? assemblyRows.find((row) => row.id === application.assembly_id)
      : undefined;
    const catalogIds = (assembly?.items ?? [])
      .map((item) => item.catalog_id)
      .filter((id): id is string => Boolean(id));
    return catalogApprovalsForJob(materialCatalog, {
      roofSystem:
        application.roof_system ??
        (legacy.roofingSystem ? dbRoofSystemFromChecklist(legacy.roofingSystem) : null),
      underlayment: application.underlayment ?? null,
      // Omit the key when empty: the callee treats a missing key
      // exactly like an empty list (exactOptionalPropertyTypes).
      ...(catalogIds.length ? { catalogIds } : {}),
    });
  };

  const officialLinksForApplication = (application: PermitApplication) => {
    const record = jurisdictionRecordFor(application);
    return officialLinksFor({
      portalUrl: portalUrlFor(application) || null,
      county: record?.county ?? null,
      municipality: record?.municipality ?? null,
    });
  };

  const nocStatusLabelFor = (application: PermitApplication): string => {
    const status = nocStatusFor(application);
    if (status === "recorded") {
      const noc = nocRowFor(application);
      return `Recorded with the Clerk (${noc?.recording_county || "county not recorded"}, instrument ${noc?.instrument_number || "not recorded"}, ${noc?.recorded_on || "date not recorded"})`;
    }
    return {
      not_started: "Not prepared yet",
      prepared: "Prepared — waiting for the owner's signature",
      signed: "Signed — waiting for notarization",
      notarized: "Notarized — waiting to be recorded with the Clerk",
      recorded: "Recorded",
    }[status];
  };

  const affidavitStatusLabelFor = (application: PermitApplication): string =>
    ({
      not_prepared: "Not prepared yet",
      prepared: "Prepared — waiting for the qualifier's signature",
      signed: "Signed — waiting for notarization",
      notarized: "Notarized — give it to the roofing inspector at the first inspection",
      filed: "Filed with the inspector",
    })[affidavitStatusFor(application)];

  /** The measured drawing the packet code resolves for an application: the
   * job's linked drawing for its property, else the property's latest. */
  const resolveDrawing = (application: PermitApplication) => {
    const job = jobs.find((candidate) => candidate.id === application.roof_job_id);
    const drawingsForJobProperty =
      workspace.data?.roofDrawings?.filter((drawing) => drawing.property_id === job?.property_id) ??
      [];
    const linked = job?.drawing_id
      ? drawingsForJobProperty.find((drawing) => drawing.id === job.drawing_id)
      : undefined;
    const selected = linked ?? drawingsForJobProperty[0];
    return {
      job,
      drawingRow: selected,
      roofDrawing: (selected?.geometry as unknown as RoofDrawing | null) ?? null,
    };
  };

  const readinessInputFor = (application: PermitApplication): PermitReadinessInput => {
    const legacy = parseSavedPermitDetails(application.notes);
    const { roofDrawing } = resolveDrawing(application);
    const applicationApprovals = approvals.filter(
      (item) => item.permit_application_id === application.id,
    );
    const noc = nocTracking.find((item) => item.permit_application_id === application.id);
    return {
      application: {
        jurisdiction_name: application.jurisdiction_name,
        jurisdiction_id: application.jurisdiction_id ?? null,
        permit_type: application.permit_type,
        assembly_id: application.assembly_id ?? null,
        roof_system:
          application.roof_system ??
          (legacy.roofingSystem ? dbRoofSystemFromChecklist(legacy.roofingSystem) : null),
        underlayment: application.underlayment ?? null,
        attachment_method: application.attachment_method ?? null,
        folio_number: application.folio_number ?? legacy.propertyFolio,
        legal_description: application.legal_description ?? null,
        owner_name: application.owner_name ?? null,
        contract_value_cents: application.contract_value_cents ?? null,
        portal_url: portalUrlFor(application) || null,
      },
      settings: {
        company_name: permitSettings?.company_name ?? null,
        company_legal_name: permitSettings?.company_legal_name ?? null,
        company_address_line: permitSettings?.company_address_line ?? null,
        company_city: permitSettings?.company_city ?? null,
        company_state: permitSettings?.company_state ?? null,
        company_zip: permitSettings?.company_zip ?? null,
        qualifier_name: permitSettings?.qualifier_name ?? null,
        ccc_license_number: permitSettings?.ccc_license_number ?? null,
      },
      hasDrawing: !!roofDrawing,
      approvalCount: applicationApprovals.length,
      verifiedApprovalCount: applicationApprovals.filter(
        (item) => item.approval_status === "verified",
      ).length,
      noc: noc
        ? {
            assessed: noc.assessment_status !== "not_assessed",
            required: noc.assessment_status === "required",
            recorded: noc.recording_status === "recorded",
          }
        : null,
      documents: {
        packageGenerated: packageGeneratedFor(application),
        nocStatus: nocStatusFor(application),
        affidavitStatus: affidavitStatusFor(application),
      },
    };
  };

  const checklistFor = (application: PermitApplication): PermitChecklistResult | null => {
    if (!application.jurisdiction_code) return null;
    const legacy = parseSavedPermitDetails(application.notes);
    const checklistSystem = checklistSystemFromDb(application.roof_system) ?? legacy.roofingSystem;
    try {
      return getPermitChecklist({
        profileId: application.jurisdiction_code,
        ...(checklistSystem ? { roofingSystem: checklistSystem } : {}),
        ...(legacy.projectKind ? { projectKind: legacy.projectKind } : {}),
        folio: application.folio_number ?? legacy.propertyFolio,
        parcelAuthorityVerified: !!application.parcel_reviewed_at || legacy.parcelAuthorityVerified,
      });
    } catch {
      return null;
    }
  };

  const buildPortalPayloadFor = (application: PermitApplication, portalUrl: string) => {
    const legacy = parseSavedPermitDetails(application.notes);
    const { job, roofDrawing } = resolveDrawing(application);
    const noc = nocTracking.find((item) => item.permit_application_id === application.id);
    return buildPermitPortalPayload({
      jurisdiction: application.jurisdiction_name,
      profileId: application.jurisdiction_code ?? null,
      portalUrl,
      permitType: application.permit_type,
      propertyAddress: job?.address ?? "",
      propertyFolio: application.folio_number ?? legacy.propertyFolio,
      projectKind: legacy.projectKind,
      roofingSystem: checklistSystemFromDb(application.roof_system) ?? legacy.roofingSystem,
      applicationNotes: application.notes ?? "",
      permitFeeCents: application.fee_cents,
      companyName: permitSettings?.company_name ?? null,
      ownerName: application.owner_name ?? null,
      ownerPhone: application.owner_phone ?? null,
      ownerEmail: application.owner_email ?? null,
      ownerMailingAddress: application.owner_mailing_address ?? null,
      legalDescription: application.legal_description ?? null,
      underlayment: application.underlayment ?? null,
      attachmentMethod: application.attachment_method ?? null,
      contractValueCents: application.contract_value_cents ?? null,
      company: {
        legalName: permitSettings?.company_legal_name ?? null,
        addressLine: permitSettings?.company_address_line ?? null,
        city: permitSettings?.company_city ?? null,
        state: permitSettings?.company_state ?? null,
        zip: permitSettings?.company_zip ?? null,
        phone: permitSettings?.company_phone ?? null,
        email: permitSettings?.company_email ?? null,
      },
      qualifier: permitSettings ?? null,
      productApprovals: approvals
        .filter((item) => item.permit_application_id === application.id)
        .map((item) => ({
          kind: item.approval_kind,
          number: item.approval_number,
          manufacturer: item.manufacturer,
          productName: item.product_name,
        })),
      noticeOfCommencement: noc
        ? {
            assessmentStatus: noc.assessment_status,
            recordingStatus: noc.recording_status,
            contractValueCents: noc.contract_value_cents,
            thresholdAmountCents: noc.threshold_amount_cents,
            recordingCounty: noc.recording_county,
            instrumentNumber: noc.instrument_number,
            recordedOn: noc.recorded_on,
          }
        : null,
      roofDrawing,
      checklist: checklistFor(application),
    });
  };

  const transitionStatus = useMutation({
    mutationFn: ({
      id,
      to,
      correctionsNote,
    }: {
      id: string;
      to: PermitApplicationStatus;
      correctionsNote?: string;
    }) =>
      updatePermitApplication({
        data: {
          id,
          changes: {
            application_status: to,
            ...(correctionsNote !== undefined ? { corrections_note: correctionsNote } : {}),
          },
        },
      }),
    onSuccess: async () => {
      toast.success("Permit status updated.");
      setCancelConfirmId("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not update application."),
  });

  const saveEdit = useMutation({
    mutationFn: (id: string) => {
      const roofSystem = editDraft.roof_system ?? "";
      return updatePermitApplication({
        data: {
          id,
          changes: {
            jurisdiction_name: editDraft.jurisdiction_name?.trim() || undefined,
            jurisdiction_id: editDraft.jurisdiction_id || null,
            permit_type:
              editDraft.permit_type === "Other"
                ? editPermitTypeOther.trim() || "Other"
                : editDraft.permit_type?.trim() || undefined,
            permit_number: editDraft.permit_number?.trim() || null,
            process_number: editDraft.process_number?.trim() || null,
            fee_cents: dollarsToCents(editDraft.fee_dollars ?? ""),
            roof_system: roofSystem ? (roofSystem as DbRoofSystem) : null,
            underlayment: editDraft.underlayment?.trim() || null,
            attachment_method: editDraft.attachment_method?.trim() || null,
            contract_value_cents: dollarsToCents(editDraft.contract_value_dollars ?? ""),
            owner_name: editDraft.owner_name?.trim() || null,
            owner_email: editDraft.owner_email?.trim() || null,
            owner_phone: editDraft.owner_phone?.trim() || null,
            owner_mailing_address: editDraft.owner_mailing_address?.trim() || null,
            folio_number: editDraft.folio_number?.trim() || null,
            legal_description: editDraft.legal_description?.trim() || null,
            expires_at: editDraft.expires_at || null,
            corrections_note: editDraft.corrections_note?.trim() || null,
            notes: editDraft.notes ?? "",
          },
        },
      });
    },
    onSuccess: async () => {
      toast.success("Permit application details saved.");
      setEditingId("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save application details."),
  });

  const deleteApplication = useMutation({
    mutationFn: (id: string) => deletePermitApplication({ data: { id } }),
    onSuccess: async () => {
      toast.success("Permit application deleted. Its inspections were removed with it.");
      setExpandedId("");
      setDeleteConfirmId("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not delete application."),
  });
  const deleteInspection = useMutation({
    mutationFn: (id: string) => deletePermitInspection({ data: { id } }),
    onSuccess: async () => {
      toast.success("Inspection deleted.");
      setDeleteInspectionConfirmId("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not delete inspection."),
  });
  const deleteApproval = useMutation({
    mutationFn: (id: string) => deleteRoofProductApproval({ data: { id } }),
    onSuccess: async () => {
      toast.success("Product approval record deleted.");
      setDeleteApprovalConfirmId("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not delete approval."),
  });
  const saveJurisdiction = useMutation({
    mutationFn: () =>
      savePermitJurisdiction({
        data: {
          id: jurisdictionDraft.id || null,
          code: jurisdictionDraft.code.trim(),
          county: jurisdictionDraft.county as "Miami-Dade" | "Broward" | "Monroe",
          municipality: jurisdictionDraft.municipality.trim(),
          portal_name: jurisdictionDraft.portal_name.trim(),
          portal_url: jurisdictionDraft.portal_url.trim() || null,
          property_appraiser_url: jurisdictionDraft.property_appraiser_url.trim() || null,
          inspection_url: jurisdictionDraft.inspection_url.trim() || null,
          noc_threshold_cents: dollarsToCents(jurisdictionDraft.noc_threshold_dollars) ?? 0,
          notes: jurisdictionDraft.notes,
        },
      }),
    onSuccess: async () => {
      toast.success("Jurisdiction record saved.");
      setJurisdictionDraft({
        id: "",
        code: "",
        county: "Miami-Dade",
        municipality: "",
        portal_name: "",
        portal_url: "",
        property_appraiser_url: "",
        inspection_url: "",
        noc_threshold_dollars: "5000",
        notes: "",
      });
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save jurisdiction record."),
  });
  const deleteJurisdiction = useMutation({
    mutationFn: (id: string) => deletePermitJurisdiction({ data: { id } }),
    onSuccess: async () => {
      toast.success("Jurisdiction record deleted.");
      setDeleteJurisdictionConfirmId("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not delete jurisdiction record."),
  });

  const startEdit = (application: PermitApplication) => {
    const legacy = parseSavedPermitDetails(application.notes);
    setEditPermitTypeOther("");
    setEditingId(application.id);
    setExpandedId(application.id);
    setEditDraft({
      jurisdiction_name: application.jurisdiction_name ?? "",
      jurisdiction_id: application.jurisdiction_id ?? "",
      permit_type: application.permit_type ?? "",
      permit_number: application.permit_number ?? "",
      process_number: application.process_number ?? "",
      fee_dollars: centsToDollars(application.fee_cents),
      roof_system:
        application.roof_system ??
        (legacy.roofingSystem ? dbRoofSystemFromChecklist(legacy.roofingSystem) : ""),
      underlayment: application.underlayment ?? "",
      attachment_method: application.attachment_method ?? "",
      contract_value_dollars: centsToDollars(application.contract_value_cents),
      owner_name: application.owner_name ?? "",
      owner_email: application.owner_email ?? "",
      owner_phone: application.owner_phone ?? "",
      owner_mailing_address: application.owner_mailing_address ?? "",
      folio_number: application.folio_number ?? legacy.propertyFolio ?? "",
      legal_description: application.legal_description ?? "",
      expires_at: application.expires_at ?? "",
      corrections_note: application.corrections_note ?? "",
      notes: application.notes ?? "",
    });
  };

  /**
   * "Mark ready" is gated on the readiness check: when required items are
   * missing they are shown in the detail panel and staff must explicitly
   * confirm "Mark ready anyway" before the status changes.
   */
  const handleMarkReady = (application: PermitApplication) => {
    const requiredMissing = getPermitReadiness(readinessInputFor(application)).filter(
      (item) => item.severity === "required",
    );
    if (requiredMissing.length > 0) {
      setExpandedId(application.id);
      setReadyConfirmId(application.id);
      toast.error(
        `${requiredMissing.length} required item${requiredMissing.length === 1 ? " is" : "s are"} still missing. Review them in the permit detail before marking ready.`,
      );
      return;
    }
    transitionStatus.mutate({ id: application.id, to: "ready_to_submit" });
  };

  /** Documents auto-load when a permit's detail is expanded. */
  useEffect(() => {
    if (!expandedId) return;
    const application = applications.find((item) => item.id === expandedId);
    if (application) void loadPermitFiles(application);
    // loadPermitFiles is stable enough for this effect; re-run on expansion only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedId]);
  const assemblies = (workspace.data?.assemblies ?? []) as unknown as RoofAssemblyRow[];
  const catalog = (workspace.data?.catalog ?? []) as unknown as AssemblyCatalogEntry[];
  // Permit-form dropdown options, derived from the catalog and the
  // assemblies themselves (never a hand-typed list): underlayments are
  // the catalog's underlayment products; attachment methods are the ones
  // the company's assemblies actually use.
  const underlaymentOptions = underlaymentCatalogOptions(catalog);
  const attachmentOptions = attachmentMethodOptions(assemblies, catalog);
  const pickerAssemblies = assembliesForPermitSystem(assemblies, roofingSystem);
  const selectedAssembly = pickerAssemblies.find((assembly) => assembly.id === assemblyId);

  const jurisdictionChecklist = getPermitChecklist({
    profileId: jurisdictionProfileId,
    roofingSystem,
    projectKind,
    folio: propertyFolio,
    parcelAuthorityVerified: parcelAuthorityVerified,
  });

  const markSubmitted = useMutation({
    mutationFn: (id: string) =>
      updatePermitApplication({
        data: {
          id,
          changes: { application_status: "submitted", submitted_at: new Date().toISOString() },
        },
      }),
    onSuccess: async () => {
      toast.success(
        "Marked as submitted. This only records it here — make sure it was really submitted in the official portal.",
      );
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not update application."),
  });
  const savePermitDetails = useMutation({
    mutationFn: ({
      id,
      permitNumber,
      expiresAt,
    }: {
      id: string;
      permitNumber: string;
      expiresAt: string;
    }) =>
      updatePermitApplication({
        data: {
          id,
          changes: { permit_number: permitNumber.trim() || null, expires_at: expiresAt || null },
        },
      }),
    onSuccess: async (_saved, variables) => {
      setPermitNumbers((current) => {
        const next = { ...current };
        delete next[variables.id];
        return next;
      });
      setExpiryDates((current) => {
        const next = { ...current };
        delete next[variables.id];
        return next;
      });
      toast.success("Permit details saved.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save permit details."),
  });
  const saveAssembly = useMutation({
    mutationFn: ({ id, assemblyId }: { id: string; assemblyId: string }) =>
      updatePermitApplication({
        data: { id, changes: { assembly_id: assemblyId || null } },
      }),
    onSuccess: async () => {
      toast.success("Roof assembly saved on the application.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save the roof assembly."),
  });
  const recordRejection = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      recordPermitRejection({ data: { id, reason } }),
    onSuccess: async (_saved, variables) => {
      setRejectionReasons((current) => {
        const next = { ...current };
        delete next[variables.id];
        return next;
      });
      toast.success("Rejection recorded with the reason provided.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not record rejection."),
  });
  const recordIssuance = useMutation({
    mutationFn: ({ id, issuedAt }: { id: string; issuedAt: string }) => {
      const application = applications.find((item) => item.id === id);
      if (!application?.permit_number?.trim())
        throw new Error("Enter the official permit number before recording issuance.");
      if (!application.submitted_at)
        throw new Error("Record the actual submission date before recording issuance.");
      return updatePermitApplication({
        data: {
          id,
          changes: {
            application_status: "issued",
            issued_at: new Date(issuedAt + "T12:00:00").toISOString(),
          },
        },
      });
    },
    onSuccess: async (_saved, variables) => {
      setIssuanceDates((current) => {
        const next = { ...current };
        delete next[variables.id];
        return next;
      });
      toast.success("Permit issuance recorded from the official document.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not record permit issuance."),
  });
  const saveInspectionConfirmation = useMutation({
    mutationFn: ({ id, confirmationNumber }: { id: string; confirmationNumber: string }) =>
      updatePermitInspection({
        data: {
          id,
          changes: { confirmation_number: confirmationNumber.trim() || null },
        },
      }),
    onSuccess: async (_saved, variables) => {
      setInspectionConfirmations((current) => {
        const next = { ...current };
        delete next[variables.id];
        return next;
      });
      toast.success("Inspection confirmation details saved.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save confirmation details."),
  });
  const loadPermitFiles = async (application: (typeof applications)[number]) => {
    try {
      const folder = `${application.company_id}/${application.id}`;
      const { data, error } = await supabase.storage.from("permit-documents").list(folder, {
        limit: 100,
        sortBy: { column: "created_at", order: "desc" },
      });
      if (error) throw error;
      setPermitFiles((current) => ({
        ...current,
        [application.id]: (data ?? [])
          .filter((file) => file.id && file.name)
          .map((file) => ({
            name: file.name,
            path: `${folder}/${file.name}`,
          })),
      }));
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not load permit documents. Apply the storage migration first.",
      );
    }
  };

  const uploadPermitFile = async (application: (typeof applications)[number], file?: File) => {
    if (!file) return;
    const validation = validatePermitDocument(file);
    if (!validation.valid) {
      toast.error(validation.reason);
      return;
    }
    setFileBusy((current) => ({ ...current, [application.id]: true }));
    try {
      const path = buildPermitDocumentPath(
        application.company_id,
        application.id,
        validation.safeName,
        crypto.randomUUID(),
      );
      const { error } = await supabase.storage.from("permit-documents").upload(path, file, {
        contentType: file.type,
        cacheControl: "3600",
        upsert: false,
      });
      if (error) throw error;
      toast.success("Permit document uploaded securely.");
      // Audit trail: record the upload server-side (best-effort; the file
      // is already stored, so a logging failure must not fail the upload).
      void recordPermitDocumentUpload({
        data: {
          application_id: application.id,
          file_name: validation.safeName,
          storage_path: path,
        },
      }).catch(() => undefined);
      await loadPermitFiles(application);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not upload permit document.");
    } finally {
      setFileBusy((current) => ({ ...current, [application.id]: false }));
    }
  };

  const openPermitFile = async (path: string) => {
    // Open the tab synchronously in the click handler so popup blockers do not
    // discard it while the signed-URL request is in flight.
    const documentTab = window.open("about:blank", "_blank");
    if (!documentTab) {
      toast.error("Allow pop-ups for this CRM to open permit documents.");
      return;
    }
    documentTab.opener = null;
    documentTab.document.title = "Opening secure permit document…";
    try {
      const { data, error } = await supabase.storage
        .from("permit-documents")
        .createSignedUrl(path, 60);
      if (error || !data?.signedUrl)
        throw error ?? new Error("Could not create a secure document link.");
      documentTab.location.replace(data.signedUrl);
    } catch (error) {
      documentTab.close();
      toast.error(error instanceof Error ? error.message : "Could not open permit document.");
    }
  };

  const downloadPermitPacket = async (application: (typeof applications)[number]) => {
    try {
      const { job, roofDrawing } = resolveDrawing(application);
      const jurisdictionChecklist = checklistFor(application);
      const relatedInspections = inspections.filter(
        (item) => item.application_id === application.id,
      );
      const documentFolder = `${application.company_id}/${application.id}`;
      const { data: storedDocuments, error: documentsError } = await supabase.storage
        .from("permit-documents")
        .list(documentFolder, { limit: 100, sortBy: { column: "created_at", order: "desc" } });
      if (documentsError) throw documentsError;
      const attachments = await Promise.all(
        (storedDocuments ?? [])
          .filter((file) => file.id && file.name)
          .map(async (file) => {
            const path = `${documentFolder}/${file.name}`;
            const { data: blob, error } = await supabase.storage
              .from("permit-documents")
              .download(path);
            if (error || !blob) throw error ?? new Error(`Could not download ${file.name}.`);
            return {
              name: file.name,
              contentType: blob.type || "application/octet-stream",
              bytes: new Uint8Array(await blob.arrayBuffer()),
            };
          }),
      );
      const noc = nocTracking.find((item) => item.permit_application_id === application.id);
      const portalPreparation = buildPortalPayloadFor(application, portalUrlFor(application));
      const readinessInput = readinessInputFor(application);
      const missingInfo = getPacketMissingInfo(readinessInput).map(
        (item: PermitMissingItem) => item.label,
      );
      let roofSquares: number | null = null;
      let roofPitchSummary: string | null = null;
      if (roofDrawing) {
        try {
          const measured = measureDrawing(roofDrawing);
          roofSquares = Math.round(measured.squares * 100) / 100;
          roofPitchSummary = measured.planes
            .map((plane) => `${plane.name}: ${Math.round(plane.pitch * 10) / 10}/12`)
            .join("; ");
        } catch {
          roofSquares = null;
          roofPitchSummary = null;
        }
      }
      const applicationAssembly = application.assembly_id
        ? assemblies.find((assembly) => assembly.id === application.assembly_id)
        : undefined;
      const packetAssembly = applicationAssembly
        ? {
            name: applicationAssembly.name,
            system: applicationAssembly.system,
            description: applicationAssembly.description,
            items: resolveAssemblyBom(applicationAssembly, catalog).map((line) => ({
              item: line.item,
              unit: line.unit,
              qtyRule: formatBomQtyRule(line),
              waste: line.waste,
              note: line.note || null,
              approvalInfo: line.description || null,
            })),
          }
        : null;
      const mergedBytes = await assemblePermitPacketPdf(
        {
          company: {
            // The packet fields are `string | null` optionals; the workspace
            // settings are plain strings, absent only when settings have not
            // loaded — normalize that absence to null.
            companyName: permitSettings?.company_name ?? null,
            legalName: permitSettings?.company_legal_name ?? null,
            addressLine: permitSettings?.company_address_line ?? null,
            city: permitSettings?.company_city ?? null,
            state: permitSettings?.company_state ?? null,
            zip: permitSettings?.company_zip ?? null,
            qualifierName: permitSettings?.qualifier_name ?? null,
            cccLicenseNumber: permitSettings?.ccc_license_number ?? null,
            phone: permitSettings?.company_phone || permitSettings?.qualifier_phone || null,
            email: permitSettings?.company_email || permitSettings?.qualifier_email || null,
            qualifierPhone: permitSettings?.qualifier_phone ?? null,
            qualifierEmail: permitSettings?.qualifier_email ?? null,
          },
          ownerName: application.owner_name ?? null,
          ownerEmail: application.owner_email ?? null,
          ownerPhone: application.owner_phone ?? null,
          ownerMailingAddress: application.owner_mailing_address ?? null,
          folioNumber:
            application.folio_number ?? parseSavedPermitDetails(application.notes).propertyFolio,
          legalDescription: application.legal_description ?? null,
          processNumber: application.process_number ?? null,
          roofSystem: application.roof_system ?? null,
          underlayment: application.underlayment ?? null,
          attachmentMethod: application.attachment_method ?? null,
          contractValueCents: application.contract_value_cents ?? null,
          roofSquares,
          roofPitchSummary,
          missingInfo,
          jobTitle: job?.title ?? "Roofing job",
          propertyAddress: job?.address ?? "",
          jurisdiction: application.jurisdiction_name,
          permitType: application.permit_type,
          permitNumber: application.permit_number,
          status: application.application_status,
          portalUrl: application.portal_url,
          submittedAt: application.submitted_at,
          issuedAt: application.issued_at,
          expiresAt: application.expires_at,
          feeCents: application.fee_cents,
          applicationNotes: application.notes,
          assembly: packetAssembly,
          roofDrawing,
          jurisdictionChecklist,
          officialFormNames: portalPreparation.jurisdiction.officialFormMap.formNames,
          officialFormSources: portalPreparation.jurisdiction.officialFormMap.officialSources,
          documents: (storedDocuments ?? [])
            .filter((file) => file.id && file.name)
            .map((file) => file.name),
          productApprovals: approvals
            .filter((item) => item.permit_application_id === application.id)
            .map((item) => ({
              kind: item.approval_kind,
              number: item.approval_number,
              manufacturer: item.manufacturer,
              productName: item.product_name,
              status: item.approval_status,
              expiresOn: item.expires_on,
              hvhzStatus: item.hvhz_status,
              codeEdition: item.code_edition,
            })),
          noticeOfCommencement: (() => {
            const noc = nocTracking.find((item) => item.permit_application_id === application.id);
            return noc
              ? {
                  assessmentStatus: noc.assessment_status,
                  recordingStatus: noc.recording_status,
                  contractValueCents: noc.contract_value_cents,
                  thresholdAmountCents: noc.threshold_amount_cents,
                  recordingCounty: noc.recording_county,
                  instrumentNumber: noc.instrument_number,
                  recordedOn: noc.recorded_on,
                  assessmentBasis: noc.assessment_basis,
                }
              : null;
          })(),
          catalogApprovals: catalogApprovalsFor(application).map((reference) => ({
            kind: reference.kind,
            number: reference.number,
            item: reference.item,
            system: reference.system,
          })),
          officialLinks: (() => {
            const links = officialLinksForApplication(application);
            return {
              portalUrl: links.portalUrl,
              floridaProductApprovalSearchUrl: links.floridaProductApprovalSearchUrl,
              miamiDadeNoaSearchUrl: links.miamiDadeNoaSearchUrl,
              recordsSearch: links.recordsSearch,
            };
          })(),
          documentStatuses: {
            noticeOfCommencement: nocStatusLabelFor(application),
            nailingAffidavit: affidavitStatusLabelFor(application),
          },
          inspections: relatedInspections.map((item) => ({
            type: item.inspection_type,
            status: item.scheduling_status,
            scheduledAt: item.scheduled_at,
            completedAt: item.completed_at,
            confirmationNumber: item.confirmation_number,
            notes: item.notes,
          })),
        },
        attachments,
      );
      const bytesForDownload = mergedBytes;
      const pdfBuffer = new ArrayBuffer(bytesForDownload.byteLength);
      new Uint8Array(pdfBuffer).set(bytesForDownload);
      const blob = new Blob([pdfBuffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const safeNumber = String(application.permit_number || application.id.slice(0, 8)).replace(
        /[^a-zA-Z0-9_-]/g,
        "-",
      );
      link.href = url;
      link.download = `roofer-masters-permit-summary-${safeNumber}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Give the browser time to begin consuming the object URL before revoking it.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      // The toast must describe what was actually merged: with no uploaded
      // documents the packet is the CRM record summary alone.
      toast.success(
        attachments.length > 0
          ? `Permit packet generated — record summary merged with ${attachments.length} uploaded source document${attachments.length === 1 ? "" : "s"}.`
          : "Permit packet generated — record summary only; no uploaded source documents were attached.",
      );
      // Audit trail for the packet generation (best-effort; the download
      // already succeeded, so a logging failure must not fail it).
      void recordPermitEvent({
        data: { application_id: application.id, action: "packet_generated" },
      })
        .then(() => refresh())
        .catch(() => undefined);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not generate permit summary.");
      return false;
    }
  };

  const documentDataFor = (application: PermitApplication): PermitDocumentData => {
    const { job } = resolveDrawing(application);
    const record = jurisdictionRecordFor(application);
    const settings = permitSettings;
    const companyAddress =
      [
        settings?.company_address_line,
        settings?.company_city,
        settings?.company_state,
        settings?.company_zip,
      ]
        .filter(Boolean)
        .join(", ") || null;
    const legacy = parseSavedPermitDetails(application.notes);
    return {
      companyName: settings?.company_legal_name || settings?.company_name || null,
      companyAddress,
      companyPhone: settings?.company_phone || settings?.qualifier_phone || null,
      companyEmail: settings?.company_email || settings?.qualifier_email || null,
      qualifierName: settings?.qualifier_name || null,
      cccLicenseNumber: settings?.ccc_license_number || null,
      ownerName: application.owner_name ?? null,
      ownerMailingAddress: application.owner_mailing_address ?? null,
      propertyAddress: job?.address ?? null,
      legalDescription: application.legal_description ?? null,
      folioNumber: application.folio_number ?? legacy.propertyFolio ?? null,
      permitNumber: application.permit_number ?? null,
      jurisdictionName: application.jurisdiction_name ?? null,
      county: record?.county ?? null,
      permitType: application.permit_type ?? null,
      roofSystem: application.roof_system ?? null,
      underlayment: application.underlayment ?? null,
    };
  };

  const generateDocumentsPackage = async (application: PermitApplication) => {
    setPackageBusy((current) => ({ ...current, [application.id]: true }));
    try {
      const data = documentDataFor(application);
      const [nocBytes, affidavitBytes, packageBytes] = await Promise.all([
        createNoticeOfCommencementPdf(data),
        createNailingAffidavitPdf(data),
        assemblePermitDocumentsPackagePdf(data),
      ]);
      const folder = `${application.company_id}/${application.id}`;
      const uploads: Array<{ name: string; bytes: Uint8Array }> = [
        { name: PERMIT_DOCUMENT_FILE_NAMES.noticeOfCommencement, bytes: nocBytes },
        { name: PERMIT_DOCUMENT_FILE_NAMES.nailingAffidavit, bytes: affidavitBytes },
        { name: PERMIT_DOCUMENT_FILE_NAMES.package, bytes: packageBytes },
      ];
      for (const upload of uploads) {
        const path = `${folder}/${upload.name}`;
        const buffer = new ArrayBuffer(upload.bytes.byteLength);
        new Uint8Array(buffer).set(upload.bytes);
        const { error } = await supabase.storage
          .from("permit-documents")
          .upload(path, new Blob([buffer], { type: "application/pdf" }), {
            contentType: "application/pdf",
            upsert: true,
          });
        if (error) throw error;
        // Audit trail (best-effort; the file is stored, so a logging
        // failure must not fail the generation).
        void recordPermitDocumentUpload({
          data: {
            application_id: application.id,
            file_name: upload.name,
            storage_path: path,
          },
        }).catch(() => undefined);
      }
      // Generation marks the affidavit "prepared" only when it has not been
      // prepared before — a later status (signed/notarized/filed) is never
      // downgraded by regenerating the papers.
      if (affidavitStatusFor(application) === "not_prepared") {
        await savePermitAffidavitTracking({
          data: { permit_application_id: application.id, status: "prepared", notes: "" },
        }).catch(() => undefined);
      }
      // Download the merged package for printing.
      const packageBuffer = new ArrayBuffer(packageBytes.byteLength);
      new Uint8Array(packageBuffer).set(packageBytes);
      const blob = new Blob([packageBuffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = PERMIT_DOCUMENT_FILE_NAMES.package;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(
        "Documents package ready: Notice of Commencement + nailing affidavit, filled in from this permit. Print, sign, and get them notarized.",
      );
      await loadPermitFiles(application);
      await refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not generate the documents package.",
      );
    } finally {
      setPackageBusy((current) => ({ ...current, [application.id]: false }));
    }
  };

  const submitAndOpenPortal = async (application: PermitApplication) => {
    const portalUrl = portalUrlFor(application);
    if (!portalUrl) {
      toast.error(
        "No portal link is saved for this permit or its city/county record. Add one in the permit details or the jurisdiction record first.",
      );
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(portalUrl);
    } catch {
      toast.error("The portal URL is invalid.");
      return;
    }
    if (parsed.protocol !== "https:") {
      toast.error("Only verified HTTPS portal URLs can be opened.");
      return;
    }
    const portalTab = window.open("about:blank", "_blank");
    if (!portalTab) {
      toast.error("Allow pop-ups for this CRM to open the permit portal.");
      return;
    }
    portalTab.opener = null;
    try {
      const packetReady = await downloadPermitPacket(application);
      if (!packetReady)
        throw new Error("Permit packet could not be generated; portal was not opened.");
      const payload = buildPortalPayloadFor(application, parsed.toString());
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      portalTab.location.replace(parsed.toString());
      void recordPermitEvent({
        data: { application_id: application.id, action: "portal_handoff" },
      })
        .then(() => refresh())
        .catch(() => undefined);
      toast.success(
        "Packet download started and the portal data was copied. Review it and submit it yourself in the city/county portal — the CRM never submits for you.",
      );
    } catch (error) {
      portalTab.close();
      toast.error(error instanceof Error ? error.message : "Could not prepare portal handoff.");
    }
  };

  /** Standalone clipboard copy of the portal payload (no navigation). */
  const copyPermitData = async (application: PermitApplication) => {
    try {
      const payload = buildPortalPayloadFor(application, portalUrlFor(application));
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      toast.success(
        "Permit data copied. Paste it into the official portal yourself; nothing was submitted.",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not copy permit data.");
    }
  };

  /** Standalone portal open (no packet, no clipboard). */
  const openPortal = (application: PermitApplication) => {
    const portalUrl = portalUrlFor(application);
    if (!portalUrl) {
      toast.error(
        "No portal link is saved for this permit or its city/county record. Add one in the permit details or the jurisdiction record first.",
      );
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(portalUrl);
    } catch {
      toast.error("The portal URL is invalid.");
      return;
    }
    if (parsed.protocol !== "https:") {
      toast.error("Only verified HTTPS portal URLs can be opened.");
      return;
    }
    const portalTab = window.open(parsed.toString(), "_blank");
    if (!portalTab) {
      toast.error("Allow pop-ups for this CRM to open the permit portal.");
      return;
    }
    portalTab.opener = null;
    void recordPermitEvent({
      data: { application_id: application.id, action: "portal_handoff" },
    })
      .then(() => refresh())
      .catch(() => undefined);
  };

  const updateInspectionStatus = useMutation({
    mutationFn: ({
      id,
      status,
      scheduledAt,
    }: {
      id: string;
      status: "scheduled" | "passed" | "failed" | "cancelled";
      scheduledAt?: string;
    }) =>
      updatePermitInspection({
        data: {
          id,
          changes: {
            scheduling_status: status,
            ...(status === "scheduled" && scheduledAt
              ? { scheduled_at: new Date(scheduledAt).toISOString() }
              : {}),
            ...(["passed", "failed"].includes(status)
              ? { completed_at: new Date().toISOString() }
              : {}),
          },
        },
      }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message || "Could not update inspection."),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold">Permit applications & inspections</h2>
          <p className="text-sm text-muted-foreground">
            Your company's permit records, tied to your roof jobs.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void refresh()}
          disabled={workspace.isFetching}
        >
          <RefreshCw className="mr-2 size-4" /> Refresh
        </Button>
      </div>

      {workspace.isLoading ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            Loading permit records…
          </CardContent>
        </Card>
      ) : workspace.error ? (
        <Card>
          <CardContent
            className="flex items-center gap-2 py-6 text-sm text-destructive"
            role="alert"
          >
            <AlertCircle className="size-4" /> {workspace.error.message}
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Company permit profile</CardTitle>
              <CardDescription>
                Your company details and your qualifier's details print on the permit documents the
                CRM creates. Check everything before filing. If something is not on record, leave it
                blank — the readiness check will list it as missing instead of guessing.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <p className="mb-2 text-sm font-medium">Company identity</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      ["company_name", "Company name", 160],
                      ["company_legal_name", "Company legal name", 200],
                      ["company_address_line", "Company address", 300],
                      ["company_city", "Company city", 120],
                      ["company_state", "Company state", 60],
                      ["company_zip", "Company ZIP", 20],
                      ["company_phone", "Company phone", 40],
                      ["company_email", "Company email", 254],
                    ] as const
                  ).map(([field, label, maxLength]) => (
                    <label key={field} className="text-xs font-medium text-muted-foreground">
                      {label}
                      <Input
                        className="mt-1"
                        value={
                          qualifierSettingsTouched[field]
                            ? qualifierSettings[field]
                            : workspace.data?.permitSettings?.[field] || ""
                        }
                        onChange={(event) => {
                          setQualifierSettings((current) => ({
                            ...current,
                            [field]: event.target.value,
                          }));
                          setQualifierSettingsTouched((current) => ({
                            ...current,
                            [field]: true,
                          }));
                        }}
                        maxLength={maxLength}
                      />
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium">Qualifier of record</p>
                <p className="mb-2 text-xs text-muted-foreground">
                  The licensed qualifier whose name and CCC license number go on permit
                  applications. The phone and email below are the qualifier's own — not the
                  company's.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      ["qualifier_name", "Qualifier name", 160],
                      ["ccc_license_number", "Qualifier CCC license number", 64],
                      ["qualifier_phone", "Qualifier phone", 40],
                      ["qualifier_email", "Qualifier email", 254],
                    ] as const
                  ).map(([field, label, maxLength]) => (
                    <label key={field} className="text-xs font-medium text-muted-foreground">
                      {label}
                      <Input
                        className="mt-1"
                        value={
                          qualifierSettingsTouched[field]
                            ? qualifierSettings[field]
                            : workspace.data?.permitSettings?.[field] || ""
                        }
                        onChange={(event) => {
                          setQualifierSettings((current) => ({
                            ...current,
                            [field]: event.target.value,
                          }));
                          setQualifierSettingsTouched((current) => ({
                            ...current,
                            [field]: true,
                          }));
                        }}
                        maxLength={maxLength}
                      />
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <Button
                  size="sm"
                  onClick={() => saveQualifierSettings.mutate()}
                  disabled={saveQualifierSettings.isPending}
                >
                  {saveQualifierSettings.isPending ? "Saving…" : "Save company permit profile"}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Jurisdiction records</CardTitle>
              <CardDescription>
                The shared city and county records are kept up to date centrally. You can add your
                own version (an "override") with the same code — your version is the one the permit
                forms use for portal links and NOC thresholds. Pick a record below to see its
                details; only the one you pick is shown.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {jurisdictions.length === 0 ? (
                <p className="text-sm text-muted-foreground">No jurisdiction records loaded.</p>
              ) : (
                <div className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass} htmlFor="jurisdiction-search">
                        Search jurisdictions
                      </label>
                      <Input
                        id="jurisdiction-search"
                        value={jurisdictionSearch}
                        onChange={(event) => setJurisdictionSearch(event.target.value)}
                        placeholder="Type a city, county, or code"
                        maxLength={120}
                      />
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="jurisdiction-browse">
                        Jurisdiction
                      </label>
                      <select
                        id="jurisdiction-browse"
                        className={inputClass}
                        value={jurisdictionBrowseId}
                        onChange={(event) => setJurisdictionBrowseId(event.target.value)}
                      >
                        <option value="">Pick a jurisdiction to see its details</option>
                        {jurisdictionBrowseOptions.map((record) => (
                          <option key={record.id} value={record.id}>
                            {record.municipality}, {record.county} County — {record.code}
                            {record.company_id ? " (your override)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {browsedJurisdiction ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 font-medium">
                          {browsedJurisdiction.municipality}, {browsedJurisdiction.county} County
                          {browsedJurisdiction.company_id ? (
                            <Badge variant="default">Your override</Badge>
                          ) : (
                            <Badge variant="secondary">Shared</Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Code: {browsedJurisdiction.code} · Portal:{" "}
                          {browsedJurisdiction.portal_name || "Not named"} · NOC threshold:{" "}
                          {new Intl.NumberFormat("en-US", {
                            style: "currency",
                            currency: "USD",
                          }).format(browsedJurisdiction.noc_threshold_cents / 100)}
                        </div>
                        {browsedJurisdiction.portal_url && (
                          <a
                            className="text-xs text-primary underline"
                            href={browsedJurisdiction.portal_url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Official portal
                          </a>
                        )}
                        {browsedJurisdiction.notes ? (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {browsedJurisdiction.notes}
                          </p>
                        ) : null}
                      </div>
                      {browsedJurisdiction.company_id ? (
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setJurisdictionDraft({
                                id: browsedJurisdiction.id,
                                code: browsedJurisdiction.code,
                                county: browsedJurisdiction.county,
                                municipality: browsedJurisdiction.municipality,
                                portal_name: browsedJurisdiction.portal_name,
                                portal_url: browsedJurisdiction.portal_url ?? "",
                                property_appraiser_url:
                                  browsedJurisdiction.property_appraiser_url ?? "",
                                inspection_url: browsedJurisdiction.inspection_url ?? "",
                                noc_threshold_dollars: String(
                                  browsedJurisdiction.noc_threshold_cents / 100,
                                ),
                                notes: browsedJurisdiction.notes ?? "",
                              })
                            }
                          >
                            <Pencil className="mr-1 size-3.5" /> Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={deleteJurisdiction.isPending}
                            onClick={() => setDeleteJurisdictionConfirmId(browsedJurisdiction.id)}
                          >
                            <Trash2 className="mr-1 size-3.5" /> Delete
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {jurisdictionBrowseOptions.length === 0
                        ? "No jurisdiction matches that search."
                        : "Pick a jurisdiction above to see its portal, code, and NOC threshold."}
                    </p>
                  )}
                </div>
              )}
              <form
                className="grid gap-3 border-t pt-4 sm:grid-cols-2 lg:grid-cols-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveJurisdiction.mutate();
                }}
              >
                <p className="text-sm font-medium sm:col-span-2 lg:col-span-3">
                  {jurisdictionDraft.id
                    ? "Edit your jurisdiction override"
                    : "Add a jurisdiction override for your company"}
                </p>
                {!jurisdictionDraft.id ? (
                  <p className="-mt-2 text-xs text-muted-foreground sm:col-span-2 lg:col-span-3">
                    Pick the jurisdiction from the list — its portal, links, and NOC threshold fill
                    in on their own. Then change only what is different for your company.
                  </p>
                ) : null}
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-code">
                    Jurisdiction code
                  </label>
                  <select
                    id="jurisdiction-code"
                    className={inputClass}
                    value={jurisdictionDraft.code}
                    onChange={(event) => {
                      const record = jurisdictionRecordForCode(event.target.value);
                      if (record) {
                        applyJurisdictionBase(record);
                      } else {
                        setJurisdictionDraft((current) => ({
                          ...current,
                          code: event.target.value,
                        }));
                      }
                    }}
                    required
                  >
                    <option value="">Choose a jurisdiction…</option>
                    {selectOptionsWithLegacy(jurisdictionCodeOptions, jurisdictionDraft.code).map(
                      (code) => {
                        const record = jurisdictionRecordForCode(code);
                        return (
                          <option key={code} value={code}>
                            {record
                              ? `${code} — ${record.municipality}, ${record.county} County`
                              : code}
                          </option>
                        );
                      },
                    )}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-county">
                    County
                  </label>
                  <select
                    id="jurisdiction-county"
                    className={inputClass}
                    value={jurisdictionDraft.county}
                    onChange={(event) =>
                      setJurisdictionDraft((current) => ({
                        ...current,
                        county: event.target.value,
                      }))
                    }
                  >
                    <option value="Miami-Dade">Miami-Dade</option>
                    <option value="Broward">Broward</option>
                    <option value="Monroe">Monroe</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-municipality">
                    Municipality
                  </label>
                  <select
                    id="jurisdiction-municipality"
                    className={inputClass}
                    value={jurisdictionDraft.municipality}
                    onChange={(event) => {
                      const record = jurisdictions.find(
                        (item) => item.municipality === event.target.value,
                      );
                      if (record) {
                        applyJurisdictionBase(record);
                      } else {
                        setJurisdictionDraft((current) => ({
                          ...current,
                          municipality: event.target.value,
                        }));
                      }
                    }}
                    required
                  >
                    <option value="">Choose a municipality…</option>
                    {selectOptionsWithLegacy(
                      jurisdictionMunicipalityOptions,
                      jurisdictionDraft.municipality,
                    ).map((municipality) => (
                      <option key={municipality} value={municipality}>
                        {municipality}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-portal-name">
                    Portal name
                  </label>
                  <select
                    id="jurisdiction-portal-name"
                    className={inputClass}
                    value={jurisdictionDraft.portal_name}
                    onChange={(event) =>
                      setJurisdictionDraft((current) => ({
                        ...current,
                        portal_name: event.target.value,
                      }))
                    }
                  >
                    <option value="">Not named</option>
                    {selectOptionsWithLegacy(
                      jurisdictionPortalNameOptions,
                      jurisdictionDraft.portal_name,
                    ).map((portalName) => (
                      <option key={portalName} value={portalName}>
                        {portalName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-portal-url">
                    Portal URL
                  </label>
                  <Input
                    id="jurisdiction-portal-url"
                    type="url"
                    placeholder="https://"
                    value={jurisdictionDraft.portal_url}
                    onChange={(event) =>
                      setJurisdictionDraft((current) => ({
                        ...current,
                        portal_url: event.target.value,
                      }))
                    }
                    maxLength={2048}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-appraiser-url">
                    Property appraiser URL
                  </label>
                  <Input
                    id="jurisdiction-appraiser-url"
                    type="url"
                    placeholder="https://"
                    value={jurisdictionDraft.property_appraiser_url}
                    onChange={(event) =>
                      setJurisdictionDraft((current) => ({
                        ...current,
                        property_appraiser_url: event.target.value,
                      }))
                    }
                    maxLength={2048}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-inspection-url">
                    Inspection URL
                  </label>
                  <Input
                    id="jurisdiction-inspection-url"
                    type="url"
                    placeholder="https://"
                    value={jurisdictionDraft.inspection_url}
                    onChange={(event) =>
                      setJurisdictionDraft((current) => ({
                        ...current,
                        inspection_url: event.target.value,
                      }))
                    }
                    maxLength={2048}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="jurisdiction-noc-threshold">
                    NOC threshold (USD)
                  </label>
                  <Input
                    id="jurisdiction-noc-threshold"
                    type="number"
                    min="0"
                    step="0.01"
                    value={jurisdictionDraft.noc_threshold_dollars}
                    onChange={(event) =>
                      setJurisdictionDraft((current) => ({
                        ...current,
                        noc_threshold_dollars: event.target.value,
                      }))
                    }
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className={labelClass} htmlFor="jurisdiction-record-notes">
                    Notes
                  </label>
                  <Input
                    id="jurisdiction-record-notes"
                    value={jurisdictionDraft.notes}
                    onChange={(event) =>
                      setJurisdictionDraft((current) => ({
                        ...current,
                        notes: event.target.value,
                      }))
                    }
                    maxLength={5000}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      !jurisdictionDraft.code.trim() ||
                      !jurisdictionDraft.municipality.trim() ||
                      dollarsToCents(jurisdictionDraft.noc_threshold_dollars) == null ||
                      saveJurisdiction.isPending
                    }
                  >
                    {saveJurisdiction.isPending
                      ? "Saving…"
                      : jurisdictionDraft.id
                        ? "Save override"
                        : "Add override"}
                  </Button>
                  {jurisdictionDraft.id ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setJurisdictionDraft({
                          id: "",
                          code: "",
                          county: "Miami-Dade",
                          municipality: "",
                          portal_name: "",
                          portal_url: "",
                          property_appraiser_url: "",
                          inspection_url: "",
                          noc_threshold_dollars: "5000",
                          notes: "",
                        })
                      }
                    >
                      Cancel edit
                    </Button>
                  ) : null}
                </div>
              </form>
            </CardContent>
          </Card>
          {notifications.length ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Bell className="size-4" /> Notifications
                  {notifications.some((item) => !item.read_at) ? (
                    <Badge variant="secondary">
                      {notifications.filter((item) => !item.read_at).length} unread
                    </Badge>
                  ) : null}
                </CardTitle>
                <CardDescription>
                  Status changes, inspection scheduling and results, and permit expiration alerts
                  for your company.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="space-y-3">
                  {notifications.slice(0, 10).map((item) => (
                    <li
                      key={item.id as string}
                      className="flex flex-wrap items-start justify-between gap-2 border-b pb-3 last:border-b-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{item.title as string}</p>
                        <p className="text-sm text-muted-foreground">{item.body as string}</p>
                        <p className="text-xs text-muted-foreground">
                          {localDateTime(item.created_at as string)}
                        </p>
                      </div>
                      {item.read_at ? (
                        <Badge variant="outline">Read</Badge>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => markNotificationRead.mutate(item.id as string)}
                          disabled={markNotificationRead.isPending}
                        >
                          Mark read
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}

          <div className="grid gap-3 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Plus className="size-4" /> New permit application
                </CardTitle>
                <CardDescription>
                  Start a draft tied to a roofing job. You submit the real permit in the official
                  portal yourself — here you only record that it was submitted.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  className="space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submitCreateApplication();
                  }}
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass} htmlFor="permit-property-address">
                        Property address
                      </label>
                      <Input
                        id="permit-property-address"
                        value={propertyAddress}
                        onChange={(event) => {
                          setPropertyAddress(event.target.value);
                          setParcelAuthorityVerified(false);
                        }}
                        placeholder="Street address, city, state ZIP"
                        maxLength={250}
                      />
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-roof-system">
                        Roof system
                      </label>
                      <select
                        id="permit-roof-system"
                        className={inputClass}
                        value={roofingSystem}
                        onChange={(event) => {
                          const next = event.target.value as RoofingSystem;
                          setRoofingSystem(next);
                          // An assembly belongs to one roof system: changing
                          // the system clears a now-mismatched selection.
                          if (
                            assemblyId &&
                            !assembliesForPermitSystem(assemblies, next).some(
                              (assembly) => assembly.id === assemblyId,
                            )
                          )
                            setAssemblyId("");
                        }}
                      >
                        <option value="low_slope">Low slope / flat</option>
                        <option value="asphalt_shingle">Asphalt shingles</option>
                        <option value="tile">Concrete / clay tile</option>
                        <option value="metal">Metal roof</option>
                        <option value="wood_shake">Wood shingles / shakes</option>
                        <option value="other">Other / mixed</option>
                      </select>
                    </div>
                  </div>
                  {matchedProperty ? (
                    <p className="text-xs text-muted-foreground">
                      {matchedJob
                        ? `Matched to the job “${matchedJob.title ?? "Roofing job"}” for this property.`
                        : "This property is on file. A job will be created for this property on save."}
                    </p>
                  ) : propertyAddress.trim().length >= 5 ? (
                    <p className="text-xs text-muted-foreground">
                      No saved property matches this address yet — pick the roofing job below, or
                      add the property first.
                    </p>
                  ) : null}
                  {selectedMeasurement ? (
                    <p className="text-xs text-muted-foreground">
                      Measured roof: {selectedMeasurement.squares.toFixed(1)} squares (
                      {Math.round(selectedMeasurement.areaSqFt).toLocaleString()} sq ft)
                      {selectedMeasurement.maxPitch > 0
                        ? ` · pitch up to ${selectedMeasurement.maxPitch.toFixed(1)}:12`
                        : ""}{" "}
                      — from the saved measurement.
                    </p>
                  ) : null}
                  {jurisdictionSuggestion ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-2 text-xs">
                      <span>
                        Suggested jurisdiction: <strong>{jurisdictionSuggestion.label}</strong> —{" "}
                        {jurisdictionSuggestion.reason}. Check it before filing.
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setJurisdictionTouched(true);
                          if (jurisdictionSuggestion.record) {
                            applyJurisdictionRecord(jurisdictionSuggestion.record);
                          } else {
                            setJurisdiction(jurisdictionSuggestion.label);
                            setParcelAuthorityVerified(false);
                          }
                        }}
                      >
                        Use suggestion
                      </Button>
                    </div>
                  ) : null}
                  <div>
                    <label className={labelClass} htmlFor="permit-job">
                      Roofing job
                    </label>
                    <select
                      id="permit-job"
                      className={inputClass}
                      value={jobId}
                      onChange={(event) => {
                        setJobId(event.target.value);
                        setParcelAuthorityVerified(false);
                        const job = jobs.find(
                          (item: { id: string; address?: string }) =>
                            item.id === event.target.value,
                        );
                        if (job?.address) setPropertyAddress(job.address);
                      }}
                    >
                      <option value="">Choose a job…</option>
                      {jobs.map((job) => (
                        <option key={job.id} value={job.id}>
                          {job.title}
                          {job.address ? ` — ${formatMeasurementAddress(job.address)}` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="permit-jurisdiction-record">
                      Jurisdiction record
                    </label>
                    <select
                      id="permit-jurisdiction-record"
                      className={inputClass}
                      value={jurisdictionRecordId}
                      onChange={(event) => {
                        const recordId = event.target.value;
                        setJurisdictionTouched(true);
                        const record = jurisdictions.find((item) => item.id === recordId);
                        if (record) {
                          applyJurisdictionRecord(record);
                        } else {
                          setJurisdictionRecordId("");
                        }
                      }}
                    >
                      <option value="">No record selected — enter the jurisdiction manually</option>
                      {jurisdictions.map((record) => (
                        <option key={record.id} value={record.id}>
                          {record.municipality}, {record.county} County
                          {record.company_id ? " (your override)" : " (shared)"}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Picking a record fills in the jurisdiction name. The portal link saved on the
                      record shows below. The checklist you pick below decides which documents the
                      preparation checklist asks for.
                    </p>
                    {jurisdictionRecordId ? (
                      jurisdictions.find((record) => record.id === jurisdictionRecordId)
                        ?.portal_url ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Filing portal:{" "}
                          <a
                            className="text-primary underline"
                            href={
                              jurisdictions.find((record) => record.id === jurisdictionRecordId)
                                ?.portal_url ?? undefined
                            }
                            target="_blank"
                            rel="noreferrer"
                          >
                            {jurisdictions.find((record) => record.id === jurisdictionRecordId)
                              ?.portal_name || "Official portal"}
                          </a>{" "}
                          (from the jurisdiction record)
                        </p>
                      ) : (
                        <p className="mt-1 text-xs text-muted-foreground">
                          No portal is recorded for this jurisdiction.
                        </p>
                      )
                    ) : null}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass} htmlFor="permit-profile">
                        Permit office / checklist
                      </label>
                      <select
                        id="permit-profile"
                        className={inputClass}
                        value={jurisdictionProfileId}
                        onChange={(event) => {
                          const profileId = event.target.value;
                          setJurisdictionTouched(true);
                          setJurisdictionProfileId(profileId);
                          setParcelAuthorityVerified(false);
                          if (
                            profileId === CITY_OF_MIAMI_GARDENS_RESIDENTIAL_ROOFING_PROFILE.id ||
                            profileId === CITY_OF_MIAMI_GARDENS_COMMERCIAL_ROOFING_PROFILE.id
                          )
                            setJurisdiction("City of Miami Gardens, Miami-Dade County");
                          else if (profileId === CITY_OF_MIAMI_RESIDENTIAL_ROOFING_PROFILE.id)
                            setJurisdiction("City of Miami, Miami-Dade County");
                          else if (profileId === MIAMI_DADE_UNINCORPORATED_PROFILE.id)
                            setJurisdiction("Miami-Dade County — unincorporated area");
                          else if (profileId === BROWARD_COUNTY_PROFILE.id)
                            setJurisdiction("Broward County — confirm municipality");
                          else if (profileId === BROWARD_SUNRISE_RESIDENTIAL_PROFILE.id)
                            setJurisdiction("City of Sunrise, Broward County");
                          else if (profileId === BROWARD_PEMBROKE_PINES_RESIDENTIAL_PROFILE.id)
                            setJurisdiction("City of Pembroke Pines, Broward County");
                          else if (profileId === BROWARD_CORAL_SPRINGS_RESIDENTIAL_PROFILE.id)
                            setJurisdiction("City of Coral Springs, Broward County");
                          else if (profileId === BROWARD_POMPANO_BEACH_ROOFING_PROFILE.id)
                            setJurisdiction("City of Pompano Beach, Broward County");
                          else if (profileId === BROWARD_FORT_LAUDERDALE_ROOFING_PROFILE.id)
                            setJurisdiction("City of Fort Lauderdale, Broward County");
                          else if (profileId === BROWARD_MIRAMAR_RESIDENTIAL_ROOFING_PROFILE.id)
                            setJurisdiction("City of Miramar, Broward County");
                          else if (profileId === BROWARD_WESTON_ROOFING_PROFILE.id)
                            setJurisdiction("City of Weston, Broward County");
                          else if (profileId === BROWARD_DAVIE_ROOFING_PROFILE.id)
                            setJurisdiction("Town of Davie, Broward County");
                          else if (profileId === BROWARD_MARGATE_ROOFING_PROFILE.id)
                            setJurisdiction("City of Margate, Broward County");
                          else if (profileId === BROWARD_HALLANDALE_ROOFING_PROFILE.id)
                            setJurisdiction("City of Hallandale Beach, Broward County");
                          else if (profileId === MONROE_COUNTY_ROOFING_PROFILE.id)
                            setJurisdiction("Monroe County — unincorporated area");
                          else if (profileId === BROWARD_HOLLYWOOD_ROOFING_PROFILE.id)
                            setJurisdiction("City of Hollywood, Broward County");
                          else setJurisdiction("City of Hollywood, Broward County");
                        }}
                      >
                        <option value={CITY_OF_MIAMI_RESIDENTIAL_ROOFING_PROFILE.id}>
                          Miami-Dade — City of Miami residential reroof
                        </option>
                        <option value={CITY_OF_MIAMI_GARDENS_RESIDENTIAL_ROOFING_PROFILE.id}>
                          Miami-Dade — Miami Gardens residential reroof
                        </option>
                        <option value={CITY_OF_MIAMI_GARDENS_COMMERCIAL_ROOFING_PROFILE.id}>
                          Miami-Dade — Miami Gardens commercial reroof
                        </option>
                        <option value={MIAMI_DADE_UNINCORPORATED_PROFILE.id}>
                          Miami-Dade — unincorporated
                        </option>
                        <option value={MONROE_COUNTY_ROOFING_PROFILE.id}>
                          Monroe County — unincorporated roofing
                        </option>
                        <option value={BROWARD_COUNTY_PROFILE.id}>
                          Broward — county routing only
                        </option>
                        <option value={BROWARD_SUNRISE_RESIDENTIAL_PROFILE.id}>
                          Broward — City of Sunrise residential reroof
                        </option>
                        <option value={BROWARD_PEMBROKE_PINES_RESIDENTIAL_PROFILE.id}>
                          Broward — Pembroke Pines residential reroof
                        </option>
                        <option value={BROWARD_HOLLYWOOD_ROOFING_PROFILE.id}>
                          Broward — City of Hollywood roofing
                        </option>
                        <option value={BROWARD_CORAL_SPRINGS_RESIDENTIAL_PROFILE.id}>
                          Broward — Coral Springs residential reroof
                        </option>
                        <option value={BROWARD_POMPANO_BEACH_ROOFING_PROFILE.id}>
                          Broward — Pompano Beach roofing
                        </option>
                        <option value={BROWARD_FORT_LAUDERDALE_ROOFING_PROFILE.id}>
                          Broward — Fort Lauderdale roofing
                        </option>
                        <option value={BROWARD_MIRAMAR_RESIDENTIAL_ROOFING_PROFILE.id}>
                          Broward — Miramar residential roofing
                        </option>
                        <option value={BROWARD_WESTON_ROOFING_PROFILE.id}>
                          Broward — Weston roofing
                        </option>
                        <option value={BROWARD_DAVIE_ROOFING_PROFILE.id}>
                          Broward — Town of Davie roofing
                        </option>
                        <option value={BROWARD_MARGATE_ROOFING_PROFILE.id}>
                          Broward — Margate roofing
                        </option>
                        <option value={BROWARD_HALLANDALE_ROOFING_PROFILE.id}>
                          Broward — Hallandale Beach roofing
                        </option>
                      </select>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-type">
                        Permit type
                      </label>
                      <select
                        id="permit-type"
                        className={inputClass}
                        value={permitType}
                        onChange={(event) => setPermitType(event.target.value)}
                        required
                      >
                        {selectOptionsWithLegacy(PERMIT_TYPES, permitType).map((type) => (
                          <option key={type} value={type}>
                            {type}
                          </option>
                        ))}
                      </select>
                      {permitType === "Other" ? (
                        <Input
                          id="permit-type-other"
                          className="mt-2"
                          value={permitTypeOther}
                          onChange={(event) => setPermitTypeOther(event.target.value)}
                          placeholder="Describe the permit type"
                          maxLength={120}
                          required
                        />
                      ) : null}
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass} htmlFor="permit-project-kind">
                        Project type
                      </label>
                      <select
                        id="permit-project-kind"
                        className={inputClass}
                        value={projectKind}
                        onChange={(event) =>
                          setProjectKind(event.target.value as PermitProjectKind)
                        }
                      >
                        <option value="reroof">Single-family residential reroof</option>
                        <option value="multifamily_reroof">Multifamily / condominium reroof</option>
                        <option value="new_roof">New roof / new construction</option>
                        <option value="repair">Roof repair</option>
                        <option value="commercial_reroof">Commercial reroof</option>
                        <option value="unknown">Not determined</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-folio">
                        Property folio
                      </label>
                      <Input
                        id="permit-folio"
                        value={propertyFolio}
                        onChange={(event) => setPropertyFolio(event.target.value)}
                        placeholder="Parcel folio / APN for the property"
                        maxLength={80}
                      />
                      <FolioLookup
                        address={
                          propertyAddress || jobs.find((job) => job.id === jobId)?.address || ""
                        }
                        onUse={(folio, details) => {
                          setPropertyFolio(folio);
                          // A looked-up folio is a suggestion: the confirmation must be given again.
                          setParcelAuthorityVerified(false);
                          // Owner/mailing come from the county record only on this
                          // explicit action, and only into fields still empty.
                          if (details?.ownerName && !ownerName.trim()) {
                            setOwnerName(details.ownerName);
                            setAutoFillNotes((current) => ({
                              ...current,
                              ownerName:
                                "from Miami-Dade County property record — check before filing",
                            }));
                          }
                          if (details?.mailingAddress && !ownerMailingAddress.trim()) {
                            setOwnerMailingAddress(details.mailingAddress);
                            setAutoFillNotes((current) => ({
                              ...current,
                              ownerMailingAddress:
                                "from Miami-Dade County property record — check before filing",
                            }));
                          }
                        }}
                      />
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass} htmlFor="permit-owner-name">
                        Property owner name
                      </label>
                      <Input
                        id="permit-owner-name"
                        value={ownerName}
                        onChange={(event) => setOwnerName(event.target.value)}
                        maxLength={160}
                      />
                      {autoFillNotes.ownerName ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {autoFillNotes.ownerName}
                        </p>
                      ) : !ownerName.trim() && missingNotes.ownerName ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {missingNotes.ownerName}
                        </p>
                      ) : null}
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-owner-email">
                        Owner email
                      </label>
                      <Input
                        id="permit-owner-email"
                        type="email"
                        value={ownerEmail}
                        onChange={(event) => setOwnerEmail(event.target.value)}
                        maxLength={254}
                      />
                      {autoFillNotes.ownerEmail ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {autoFillNotes.ownerEmail}
                        </p>
                      ) : !ownerEmail.trim() && missingNotes.ownerEmail ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {missingNotes.ownerEmail}
                        </p>
                      ) : null}
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-owner-phone">
                        Owner phone
                      </label>
                      <Input
                        id="permit-owner-phone"
                        value={ownerPhone}
                        onChange={(event) => setOwnerPhone(event.target.value)}
                        maxLength={40}
                      />
                      {autoFillNotes.ownerPhone ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {autoFillNotes.ownerPhone}
                        </p>
                      ) : !ownerPhone.trim() && missingNotes.ownerPhone ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {missingNotes.ownerPhone}
                        </p>
                      ) : null}
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-owner-mailing">
                        Owner mailing address
                      </label>
                      <Input
                        id="permit-owner-mailing"
                        value={ownerMailingAddress}
                        onChange={(event) => setOwnerMailingAddress(event.target.value)}
                        maxLength={400}
                      />
                      {autoFillNotes.ownerMailingAddress ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {autoFillNotes.ownerMailingAddress}
                        </p>
                      ) : !ownerMailingAddress.trim() && missingNotes.ownerMailingAddress ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {missingNotes.ownerMailingAddress}
                        </p>
                      ) : null}
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-underlayment">
                        Underlayment
                      </label>
                      <select
                        id="permit-underlayment"
                        className={inputClass}
                        value={underlayment}
                        onChange={(event) => setUnderlayment(event.target.value)}
                      >
                        <option value="">Not chosen yet</option>
                        {selectOptionsWithLegacy(underlaymentOptions, underlayment).map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-attachment">
                        Attachment method
                      </label>
                      <select
                        id="permit-attachment"
                        className={inputClass}
                        value={attachmentMethod}
                        onChange={(event) => setAttachmentMethod(event.target.value)}
                      >
                        <option value="">Not chosen yet</option>
                        {selectOptionsWithLegacy(attachmentOptions, attachmentMethod).map(
                          (name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ),
                        )}
                      </select>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="permit-contract-value">
                        Contract value (USD)
                      </label>
                      <Input
                        id="permit-contract-value"
                        type="number"
                        min="0"
                        step="0.01"
                        value={contractValue}
                        onChange={(event) => setContractValue(event.target.value)}
                      />
                      {contractValueNote ? (
                        <p className="mt-1 text-xs text-muted-foreground">{contractValueNote}</p>
                      ) : !contractValue.trim() && missingContractValueNote ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {missingContractValueNote}
                        </p>
                      ) : null}
                    </div>
                    <div className="sm:col-span-2">
                      <label className={labelClass} htmlFor="permit-legal-description">
                        Legal description
                      </label>
                      <textarea
                        id="permit-legal-description"
                        className="min-h-16 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        value={legalDescription}
                        onChange={(event) => setLegalDescription(event.target.value)}
                        maxLength={4000}
                        placeholder="Lot / block / subdivision as recorded"
                      />
                    </div>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="permit-assembly">
                      Roof assembly
                    </label>
                    <select
                      id="permit-assembly"
                      className={inputClass}
                      value={assemblyId}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        setAssemblyId(nextId);
                        // The assembly states what will be installed, so
                        // its underlayment and attachment method arrive
                        // on their own; both stay changeable below.
                        const assembly = assemblies.find((item) => item.id === nextId);
                        if (assembly) {
                          const label = assemblyUnderlaymentLabel(assembly, catalog);
                          if (label) setUnderlayment(label);
                          const method = attachmentMethodForAssembly(assembly, catalog);
                          if (method) setAttachmentMethod(method);
                        }
                      }}
                    >
                      <option value="">No assembly — decide later</option>
                      {pickerAssemblies.map((assembly) => (
                        <option key={assembly.id} value={assembly.id}>
                          {assembly.name}
                        </option>
                      ))}
                    </select>
                    {pickerAssemblies.length === 0 ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        No assemblies for this roof system yet — create them under Pricing &amp;
                        materials in the dashboard settings.
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-muted-foreground">
                        The assembly names the exact material stack being installed; its bill of
                        materials prints in the permit packet. Picking one also fills in the
                        underlayment and attachment method below — you can change either one.
                      </p>
                    )}
                    {selectedAssembly ? (
                      <div className="mt-2 max-h-44 overflow-y-auto rounded-md border border-input p-3">
                        <p className="text-xs font-medium">
                          {selectedAssembly.name} — bill of materials
                        </p>
                        <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                          {resolveAssemblyBom(selectedAssembly, catalog).map((line, index) => (
                            <li key={`${line.catalogId ?? "missing"}-${index}`}>
                              {line.item}
                              {line.unit ? ` (${line.unit})` : ""} — {formatBomQtyRule(line)}
                              {line.waste ? " + waste" : ""}
                              {line.note ? ` · ${line.note}` : ""}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                  {(jurisdictionProfileId === BROWARD_SUNRISE_RESIDENTIAL_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_PEMBROKE_PINES_RESIDENTIAL_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_HOLLYWOOD_ROOFING_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_CORAL_SPRINGS_RESIDENTIAL_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_POMPANO_BEACH_ROOFING_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_FORT_LAUDERDALE_ROOFING_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_MIRAMAR_RESIDENTIAL_ROOFING_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_WESTON_ROOFING_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_DAVIE_ROOFING_PROFILE.id ||
                    jurisdictionProfileId === BROWARD_MARGATE_ROOFING_PROFILE.id ||
                    jurisdictionProfileId === MIAMI_DADE_UNINCORPORATED_PROFILE.id ||
                    jurisdictionProfileId === MONROE_COUNTY_ROOFING_PROFILE.id) && (
                    <label className="flex items-start gap-2 rounded-md border border-input p-3 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={parcelAuthorityVerified}
                        onChange={(event) => setParcelAuthorityVerified(event.target.checked)}
                      />
                      <span>{confirmationText}</span>
                    </label>
                  )}
                  <div>
                    <label className={labelClass} htmlFor="permit-jurisdiction">
                      Jurisdiction name
                    </label>
                    <Input
                      id="permit-jurisdiction"
                      value={jurisdiction}
                      onChange={(event) => {
                        setJurisdictionTouched(true);
                        setJurisdiction(event.target.value);
                      }}
                      maxLength={160}
                      required
                    />
                  </div>
                  <Card className="border-dashed">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">Permit preparation checklist</CardTitle>
                      {checklistFallbackRecord ? (
                        <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                          No checklist on file yet for {checklistFallbackRecord.municipality} —
                          showing the {checklistFallbackRecord.county} County list as a starting
                          point. Its warnings apply.
                        </p>
                      ) : null}
                      <CardDescription>
                        {jurisdictionChecklist.profile.authorityScope} Based on the{" "}
                        {jurisdictionChecklist.profile.codeEdition}, in effect through{" "}
                        {jurisdictionChecklist.profile.codeEditionEffectiveThrough}.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                      <p
                        className={
                          jurisdictionChecklist.authorityConfirmed
                            ? "font-medium text-emerald-700 dark:text-emerald-400"
                            : "font-medium text-amber-700 dark:text-amber-400"
                        }
                      >
                        {jurisdictionChecklist.authorityConfirmed
                          ? "This checklist matches the options you picked. Double-check which city or county covers the property before you file."
                          : "We have not confirmed which city or county covers this property, or the exact project scope. Do not file from this checklist yet."}
                      </p>
                      {jurisdictionChecklist.warnings.map((warning) => (
                        <p key={warning} className="text-amber-700 dark:text-amber-400">
                          {warning}
                        </p>
                      ))}
                      <p className="text-muted-foreground">
                        Official sources:{" "}
                        {jurisdictionChecklist.profile.sourceUrls.map((url, index) => (
                          <a
                            key={url}
                            className="mr-2 text-primary underline"
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Source {index + 1}
                          </a>
                        ))}
                      </p>
                      {jurisdictionChecklist.requiredRoofingSections.length > 0 && (
                        <p>
                          <strong>Roof application sections:</strong>{" "}
                          {jurisdictionChecklist.requiredRoofingSections.join(", ")}
                        </p>
                      )}
                      {jurisdictionChecklist.items.length === 0 ? (
                        <p className="text-muted-foreground">
                          No checklist is loaded for this selection. Confirm the exact city or
                          county in charge and its current permit packet before filing.
                        </p>
                      ) : (
                        <ul className="list-disc space-y-1 pl-5">
                          {jurisdictionChecklist.items.map((item) => (
                            <li key={item.id}>
                              <strong>{item.label}.</strong> {item.detail}{" "}
                              <span className="text-muted-foreground">({item.appliesWhen})</span>{" "}
                              <a
                                className="text-primary underline"
                                href={item.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Official source
                              </a>
                            </li>
                          ))}
                        </ul>
                      )}
                    </CardContent>
                  </Card>
                  <fieldset className="rounded-md border border-dashed p-3">
                    <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      From the city — after you file
                    </legend>
                    <p className="mb-3 text-xs text-muted-foreground">
                      The city gives you these when you submit. Leave blank for now.
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className={labelClass} htmlFor="permit-process-number">
                          Process number (if assigned)
                        </label>
                        <Input
                          id="permit-process-number"
                          value={processNumber}
                          onChange={(event) => setProcessNumber(event.target.value)}
                          maxLength={120}
                        />
                      </div>
                      <div>
                        <label className={labelClass} htmlFor="permit-fee">
                          Permit fee (USD)
                        </label>
                        <Input
                          id="permit-fee"
                          type="number"
                          min="0"
                          step="0.01"
                          value={permitFee}
                          onChange={(event) => setPermitFee(event.target.value)}
                        />
                      </div>
                    </div>
                  </fieldset>
                  <div>
                    <label className={labelClass} htmlFor="permit-notes">
                      Application notes / correction details
                    </label>
                    <Input
                      id="permit-notes"
                      value={applicationNotes}
                      onChange={(event) => setApplicationNotes(event.target.value)}
                      maxLength={9000}
                    />
                  </div>
                  <Button
                    type="submit"
                    disabled={
                      (!jobId && !matchedProperty) ||
                      !jurisdiction.trim() ||
                      !effectivePermitType ||
                      (permitFee.trim() !== "" &&
                        (!Number.isFinite(Number(permitFee)) || Number(permitFee) < 0)) ||
                      (contractValue.trim() !== "" &&
                        (!Number.isFinite(Number(contractValue)) || Number(contractValue) < 0)) ||
                      createApplication.isPending ||
                      findOrCreateJob.isPending
                    }
                  >
                    {createApplication.isPending ? "Saving…" : "Save draft"}
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarPlus className="size-4" /> Record an inspection
                </CardTitle>
                <CardDescription>
                  A request is not a confirmed appointment until you update it with the official
                  date and details.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  className="space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    createInspection.mutate();
                  }}
                >
                  <div>
                    <label className={labelClass} htmlFor="inspection-application">
                      Permit application
                    </label>
                    <select
                      id="inspection-application"
                      className={inputClass}
                      value={applicationId}
                      onChange={(event) => setApplicationId(event.target.value)}
                      required
                    >
                      <option value="">Choose an application…</option>
                      {applications.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.jurisdiction_name} — {item.permit_type}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="inspection-type">
                      Inspection type
                    </label>
                    <select
                      id="inspection-type"
                      className={inputClass}
                      value={inspectionType}
                      onChange={(event) => setInspectionType(event.target.value)}
                      required
                    >
                      {selectOptionsWithLegacy(INSPECTION_TYPES, inspectionType).map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </select>
                    {inspectionType === "Other" ? (
                      <Input
                        id="inspection-type-other"
                        className="mt-2"
                        value={inspectionTypeOther}
                        onChange={(event) => setInspectionTypeOther(event.target.value)}
                        placeholder="Describe the inspection type"
                        maxLength={120}
                        required
                      />
                    ) : null}
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="inspection-notes">
                      Notes
                    </label>
                    <Input
                      id="inspection-notes"
                      value={inspectionNotes}
                      onChange={(event) => setInspectionNotes(event.target.value)}
                      maxLength={5000}
                    />
                  </div>
                  <Button
                    type="submit"
                    disabled={
                      !applicationId ||
                      !(inspectionType === "Other"
                        ? inspectionTypeOther.trim()
                        : inspectionType.trim()) ||
                      createInspection.isPending
                    }
                  >
                    {createInspection.isPending ? "Saving…" : "Record request"}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ClipboardList className="size-4" /> Application register
              </CardTitle>
              <CardDescription>
                {applications.length} saved application{applications.length === 1 ? "" : "s"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {applications.length === 0 ? (
                <p className="py-5 text-sm text-muted-foreground">
                  No permit applications yet. Create the first draft above.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-sm">
                    <thead>
                      <tr className="border-b text-xs text-muted-foreground">
                        <th className="py-2 pr-3">Job</th>
                        <th className="py-2 pr-3">Jurisdiction / type</th>
                        <th className="py-2 pr-3">Permit number</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Next action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {applications.map((item) => {
                        const job = jobs.find((candidate) => candidate.id === item.roof_job_id);
                        const savedDetails = parseSavedPermitDetails(item.notes);
                        const rowAssembly = item.assembly_id
                          ? assemblies.find((assembly) => assembly.id === item.assembly_id)
                          : undefined;
                        const rowAssemblies = savedDetails.roofingSystem
                          ? assembliesForPermitSystem(assemblies, savedDetails.roofingSystem)
                          : assemblies;
                        const officialDocumentSources = item.jurisdiction_code
                          ? (() => {
                              try {
                                return getPermitOfficialDocumentSources({
                                  profileId: item.jurisdiction_code,
                                  ...(savedDetails.roofingSystem
                                    ? { roofingSystem: savedDetails.roofingSystem }
                                    : {}),
                                  ...(savedDetails.projectKind
                                    ? { projectKind: savedDetails.projectKind }
                                    : {}),
                                  folio: savedDetails.propertyFolio,
                                  parcelAuthorityVerified: savedDetails.parcelAuthorityVerified,
                                });
                              } catch {
                                return [];
                              }
                            })()
                          : [];
                        const readiness = getPermitReadiness(readinessInputFor(item));
                        const requiredMissing = readiness.filter(
                          (entry) => entry.severity === "required",
                        );
                        const recommendedMissing = readiness.filter(
                          (entry) => entry.severity === "recommended",
                        );
                        const currentStatus = item.application_status as PermitApplicationStatus;
                        const canGo = (to: PermitApplicationStatus) =>
                          currentStatus !== to && canTransitionPermitApplication(currentStatus, to);
                        const auditForItem = auditEntries.filter(
                          (entry) =>
                            entry.entity_type === "roof_permit_applications" &&
                            entry.entity_id === item.id,
                        );
                        return (
                          <Fragment key={item.id}>
                            <tr className="border-b last:border-0">
                              <td className="py-3 pr-3">
                                <div className="font-medium">{job?.title ?? "Roofing job"}</div>
                                <div className="text-xs text-muted-foreground">
                                  {job?.address ? formatMeasurementAddress(job.address) : ""}
                                </div>
                              </td>
                              <td className="py-3 pr-3">
                                {item.jurisdiction_name}
                                <div className="text-xs text-muted-foreground">
                                  {item.permit_type}
                                </div>
                                <div className="mt-2 min-w-44">
                                  <label
                                    className={labelClass}
                                    htmlFor={`permit-row-assembly-${item.id}`}
                                  >
                                    Roof assembly
                                  </label>
                                  <select
                                    id={`permit-row-assembly-${item.id}`}
                                    className={inputClass}
                                    value={item.assembly_id ?? ""}
                                    disabled={saveAssembly.isPending}
                                    onChange={(event) =>
                                      saveAssembly.mutate({
                                        id: item.id,
                                        assemblyId: event.target.value,
                                      })
                                    }
                                  >
                                    <option value="">No assembly</option>
                                    {rowAssemblies.map((assembly) => (
                                      <option key={assembly.id} value={assembly.id}>
                                        {assembly.name}
                                      </option>
                                    ))}
                                    {rowAssembly &&
                                    !rowAssemblies.some(
                                      (assembly) => assembly.id === rowAssembly.id,
                                    ) ? (
                                      <option value={rowAssembly.id}>{rowAssembly.name}</option>
                                    ) : null}
                                  </select>
                                  {rowAssembly ? (
                                    <details className="mt-1 text-xs text-muted-foreground">
                                      <summary className="cursor-pointer">
                                        {rowAssembly.name} — bill of materials (
                                        {rowAssembly.items.length})
                                      </summary>
                                      <ul className="mt-1 space-y-1">
                                        {resolveAssemblyBom(rowAssembly, catalog).map(
                                          (line, index) => (
                                            <li key={`${line.catalogId ?? "missing"}-${index}`}>
                                              {line.item}
                                              {line.unit ? ` (${line.unit})` : ""} —{" "}
                                              {formatBomQtyRule(line)}
                                              {line.waste ? " + waste" : ""}
                                              {line.note ? ` · ${line.note}` : ""}
                                              {line.description ? (
                                                <span className="block">{line.description}</span>
                                              ) : null}
                                            </li>
                                          ),
                                        )}
                                      </ul>
                                    </details>
                                  ) : null}
                                </div>
                              </td>
                              <td className="py-3 pr-3">
                                {item.jurisdiction_name}
                                <div className="text-xs text-muted-foreground">
                                  {item.permit_type}
                                </div>
                              </td>
                              <td className="py-3 pr-3">
                                <div className="flex min-w-44 flex-col gap-1">
                                  <Input
                                    aria-label="Official permit number"
                                    placeholder="Permit number"
                                    value={permitNumbers[item.id] ?? item.permit_number ?? ""}
                                    onChange={(event) =>
                                      setPermitNumbers((current) => ({
                                        ...current,
                                        [item.id]: event.target.value,
                                      }))
                                    }
                                    maxLength={120}
                                  />
                                  <Input
                                    aria-label="Permit expiration date"
                                    type="date"
                                    value={expiryDates[item.id] ?? item.expires_at ?? ""}
                                    onChange={(event) =>
                                      setExpiryDates((current) => ({
                                        ...current,
                                        [item.id]: event.target.value,
                                      }))
                                    }
                                  />
                                  <div className="text-xs text-muted-foreground">
                                    {item.fee_cents == null
                                      ? "Fee not recorded"
                                      : new Intl.NumberFormat("en-US", {
                                          style: "currency",
                                          currency: "USD",
                                        }).format(item.fee_cents / 100)}
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={savePermitDetails.isPending}
                                    onClick={() =>
                                      savePermitDetails.mutate({
                                        id: item.id,
                                        permitNumber:
                                          permitNumbers[item.id] ?? item.permit_number ?? "",
                                        expiresAt: expiryDates[item.id] ?? item.expires_at ?? "",
                                      })
                                    }
                                  >
                                    Save details
                                  </Button>
                                </div>
                              </td>
                              <td className="py-3 pr-3">
                                <div className="flex flex-col items-start gap-2">
                                  <Badge
                                    variant={
                                      item.application_status === "issued" ? "default" : "secondary"
                                    }
                                  >
                                    {PERMIT_STATUS_LABELS[
                                      item.application_status as PermitApplicationStatus
                                    ] ?? String(item.application_status).replaceAll("_", " ")}
                                  </Badge>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void downloadPermitPacket(item)}
                                  >
                                    Download merged packet
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void submitAndOpenPortal(item)}
                                    disabled={!portalUrlFor(item)}
                                  >
                                    Submit &amp; Open Portal
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void copyPermitData(item)}
                                  >
                                    <Copy className="mr-1 size-3.5" /> Copy permit data
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => openPortal(item)}
                                    disabled={!portalUrlFor(item)}
                                  >
                                    <ExternalLink className="mr-1 size-3.5" /> Open portal
                                  </Button>
                                  {!portalUrlFor(item) && (
                                    <span className="text-xs text-muted-foreground">
                                      No portal URL on this permit or its jurisdiction record — add
                                      one in the permit detail to enable the portal handoff.
                                    </span>
                                  )}
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                      setExpandedId((current) =>
                                        current === item.id ? "" : item.id,
                                      )
                                    }
                                  >
                                    {expandedId === item.id ? "Hide details" : "Details"}
                                  </Button>
                                  <div className="mt-2 flex flex-col gap-2">
                                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-primary">
                                      <Upload className="size-3.5" />{" "}
                                      {fileBusy[item.id] ? "Uploading…" : "Upload permit document"}
                                      <input
                                        className="sr-only"
                                        type="file"
                                        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                                        disabled={!!fileBusy[item.id]}
                                        onChange={(event) => {
                                          void uploadPermitFile(item, event.target.files?.[0]);
                                          event.currentTarget.value = "";
                                        }}
                                      />
                                    </label>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-7 justify-start px-0"
                                      onClick={() => void loadPermitFiles(item)}
                                    >
                                      <FileText className="mr-1 size-3.5" /> Refresh documents
                                    </Button>
                                    {(permitFiles[item.id] ?? []).map((file) => (
                                      <button
                                        key={file.path}
                                        type="button"
                                        className="inline-flex items-center gap-1 text-left text-xs text-primary hover:underline"
                                        onClick={() => void openPermitFile(file.path)}
                                      >
                                        <Download className="size-3" /> {file.name}
                                      </button>
                                    ))}
                                    {officialDocumentSources.length > 0 && (
                                      <div className="mt-2 space-y-1 border-t pt-2">
                                        <p className="text-xs font-semibold">
                                          Official forms &amp; checklist sources
                                        </p>
                                        <p className="text-xs text-muted-foreground">
                                          Open the authority documents, complete the applicable
                                          forms, then upload the signed PDFs or scans here. The CRM
                                          does not submit or auto-sign official forms.
                                        </p>
                                        {officialDocumentSources.map((source) => (
                                          <a
                                            key={source.url}
                                            href={source.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="block text-left text-xs text-primary underline underline-offset-2"
                                          >
                                            {source.label}
                                          </a>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                              <td className="py-3 pr-3">
                                {item.application_status === "draft" ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={transitionStatus.isPending}
                                    onClick={() => handleMarkReady(item)}
                                  >
                                    Mark ready
                                  </Button>
                                ) : item.application_status === "ready_to_submit" ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={markSubmitted.isPending}
                                    onClick={() => markSubmitted.mutate(item.id)}
                                  >
                                    Record submitted
                                  </Button>
                                ) : item.application_status === "submitted" ? (
                                  <div className="flex min-w-52 flex-col gap-2">
                                    <Input
                                      aria-label="Official permit issue date"
                                      type="date"
                                      value={issuanceDates[item.id] ?? ""}
                                      onChange={(event) =>
                                        setIssuanceDates((current) => ({
                                          ...current,
                                          [item.id]: event.target.value,
                                        }))
                                      }
                                    />
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      disabled={
                                        !issuanceDates[item.id] ||
                                        !item.permit_number?.trim() ||
                                        recordIssuance.isPending
                                      }
                                      onClick={() =>
                                        recordIssuance.mutate({
                                          id: item.id,
                                          issuedAt: issuanceDates[item.id] ?? "",
                                        })
                                      }
                                    >
                                      Record issued
                                    </Button>
                                    <span className="text-xs text-muted-foreground">
                                      Requires official permit number and issue date.
                                    </span>
                                    <Input
                                      aria-label="Municipal rejection reason"
                                      placeholder="Reason if rejected"
                                      value={rejectionReasons[item.id] ?? ""}
                                      onChange={(event) =>
                                        setRejectionReasons((current) => ({
                                          ...current,
                                          [item.id]: event.target.value,
                                        }))
                                      }
                                      maxLength={4000}
                                    />
                                    <Button
                                      size="sm"
                                      variant="destructive"
                                      disabled={
                                        !rejectionReasons[item.id]?.trim() ||
                                        recordRejection.isPending
                                      }
                                      onClick={() =>
                                        recordRejection.mutate({
                                          id: item.id,
                                          reason: rejectionReasons[item.id] ?? "",
                                        })
                                      }
                                    >
                                      Record rejection
                                    </Button>
                                  </div>
                                ) : (
                                  "—"
                                )}
                              </td>
                            </tr>
                            {expandedId === item.id && (
                              <tr className="border-b bg-muted/30">
                                <td colSpan={5} className="py-4 pr-3">
                                  <div className="space-y-4">
                                    <div>
                                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                        Permit pipeline
                                      </p>
                                      <div className="flex flex-wrap gap-1">
                                        {PERMIT_PIPELINE_STATUSES.map((status) => (
                                          <Badge
                                            key={status}
                                            variant={
                                              status === currentStatus ? "default" : "outline"
                                            }
                                          >
                                            {PERMIT_STATUS_LABELS[status]}
                                          </Badge>
                                        ))}
                                        {!PERMIT_PIPELINE_STATUSES.includes(currentStatus) && (
                                          <Badge variant="destructive">
                                            {PERMIT_STATUS_LABELS[currentStatus] ?? currentStatus}
                                          </Badge>
                                        )}
                                      </div>
                                      <p className="mt-1 text-xs text-muted-foreground">
                                        Owner: {item.owner_name ?? "Not recorded"} · Folio:{" "}
                                        {item.folio_number ??
                                          savedDetails.propertyFolio ??
                                          "Not recorded"}{" "}
                                        · Roof system: {item.roof_system ?? "Not recorded"} ·
                                        Contract value:{" "}
                                        {item.contract_value_cents == null
                                          ? "Not recorded"
                                          : new Intl.NumberFormat("en-US", {
                                              style: "currency",
                                              currency: "USD",
                                            }).format(item.contract_value_cents / 100)}
                                        {item.process_number
                                          ? ` · Process #: ${item.process_number}`
                                          : ""}
                                      </p>
                                      {item.corrections_note && (
                                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                                          Corrections requested: {item.corrections_note}
                                        </p>
                                      )}
                                    </div>

                                    <div className="rounded-md border p-3">
                                      <p className="text-sm font-medium">Readiness check</p>
                                      {readiness.length === 0 ? (
                                        <p className="mt-1 text-sm text-emerald-700 dark:text-emerald-400">
                                          Nothing is missing — this permit has every required field,
                                          a linked measured drawing, a product approval, and
                                          complete company / qualifier settings.
                                        </p>
                                      ) : (
                                        <div className="mt-1 grid gap-3 sm:grid-cols-2">
                                          <div>
                                            <p className="text-xs font-semibold text-destructive">
                                              Required ({requiredMissing.length})
                                            </p>
                                            {requiredMissing.length === 0 ? (
                                              <p className="text-xs text-muted-foreground">
                                                Nothing required is missing.
                                              </p>
                                            ) : (
                                              <ul className="list-disc pl-5 text-xs">
                                                {requiredMissing.map((entry) => (
                                                  <li key={entry.key}>{entry.label}</li>
                                                ))}
                                              </ul>
                                            )}
                                          </div>
                                          <div>
                                            <p className="text-xs font-semibold text-muted-foreground">
                                              Recommended ({recommendedMissing.length})
                                            </p>
                                            {recommendedMissing.length === 0 ? (
                                              <p className="text-xs text-muted-foreground">
                                                Nothing recommended is outstanding.
                                              </p>
                                            ) : (
                                              <ul className="list-disc pl-5 text-xs">
                                                {recommendedMissing.map((entry) => (
                                                  <li key={entry.key}>{entry.label}</li>
                                                ))}
                                              </ul>
                                            )}
                                          </div>
                                        </div>
                                      )}
                                      {readyConfirmId === item.id && currentStatus === "draft" && (
                                        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
                                          <p className="text-xs">
                                            Some required items above are still missing. If you mark
                                            it ready anyway, the permit becomes Packet Ready with
                                            those gaps, and the packet PDF will list them in its
                                            Missing Information section.
                                          </p>
                                          <Button
                                            size="sm"
                                            variant="destructive"
                                            disabled={transitionStatus.isPending}
                                            onClick={() => {
                                              setReadyConfirmId("");
                                              transitionStatus.mutate({
                                                id: item.id,
                                                to: "ready_to_submit",
                                              });
                                            }}
                                          >
                                            Mark ready anyway
                                          </Button>
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => setReadyConfirmId("")}
                                          >
                                            Keep editing
                                          </Button>
                                        </div>
                                      )}
                                    </div>

                                    <div className="rounded-md border p-3">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <p className="text-sm font-medium">Permit documents</p>
                                        <Button
                                          size="sm"
                                          disabled={packageBusy[item.id]}
                                          onClick={() => void generateDocumentsPackage(item)}
                                        >
                                          {packageBusy[item.id]
                                            ? "Generating…"
                                            : packageGeneratedFor(item)
                                              ? "Regenerate documents package"
                                              : "Generate documents package"}
                                        </Button>
                                      </div>
                                      <p className="mt-1 text-xs text-muted-foreground">
                                        The package fills in the Notice of Commencement and the roof
                                        deck nailing affidavit from this permit, saves both PDFs to
                                        the documents list below, and downloads the merged package
                                        ready to print and sign.
                                      </p>
                                      {(() => {
                                        const links = officialLinksForApplication(item);
                                        return (
                                          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                                            {links.portalUrl && (
                                              <a
                                                className="inline-flex items-center gap-1 text-primary underline"
                                                href={links.portalUrl}
                                                target="_blank"
                                                rel="noreferrer"
                                              >
                                                Official portal <ExternalLink className="h-3 w-3" />
                                              </a>
                                            )}
                                            <a
                                              className="inline-flex items-center gap-1 text-primary underline"
                                              href={links.floridaProductApprovalSearchUrl}
                                              target="_blank"
                                              rel="noreferrer"
                                            >
                                              Florida Product Approval search{" "}
                                              <ExternalLink className="h-3 w-3" />
                                            </a>
                                            <a
                                              className="inline-flex items-center gap-1 text-primary underline"
                                              href={links.miamiDadeNoaSearchUrl}
                                              target="_blank"
                                              rel="noreferrer"
                                            >
                                              Miami-Dade NOA search{" "}
                                              <ExternalLink className="h-3 w-3" />
                                            </a>
                                            {links.recordsSearch && (
                                              <a
                                                className="inline-flex items-center gap-1 text-primary underline"
                                                href={links.recordsSearch.url}
                                                target="_blank"
                                                rel="noreferrer"
                                              >
                                                {links.recordsSearch.label}{" "}
                                                <ExternalLink className="h-3 w-3" />
                                              </a>
                                            )}
                                          </div>
                                        );
                                      })()}
                                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                        <div>
                                          <p className="text-xs font-semibold">
                                            Notice of Commencement
                                          </p>
                                          <div className="mt-1 flex flex-wrap gap-1">
                                            {NOC_DOCUMENT_STEPS.map((step) => {
                                              const currentIndex = NOC_DOCUMENT_STEPS.findIndex(
                                                (entry) => entry.status === nocStatusFor(item),
                                              );
                                              const stepIndex = NOC_DOCUMENT_STEPS.indexOf(step);
                                              const reached =
                                                nocStatusFor(item) !== "not_started" &&
                                                stepIndex <= currentIndex;
                                              return (
                                                <Badge
                                                  key={step.status}
                                                  variant={reached ? "default" : "outline"}
                                                >
                                                  {step.label}
                                                </Badge>
                                              );
                                            })}
                                          </div>
                                          <p className="mt-1 text-xs text-muted-foreground">
                                            {nocStatusLabelFor(item)}
                                          </p>
                                          {(() => {
                                            const nocRow = nocRowFor(item);
                                            const saved = nocPaperDatesOf(nocRow);
                                            const draft = nocPaperDates[item.id] ?? {
                                              signed_on: saved.signed_on ?? "",
                                              notarized_on: saved.notarized_on ?? "",
                                            };
                                            return (
                                              <div className="mt-2 grid gap-2">
                                                <label className="text-xs">
                                                  Owner signed on
                                                  <Input
                                                    type="date"
                                                    className="mt-1"
                                                    value={draft.signed_on}
                                                    onChange={(event) =>
                                                      setNocPaperDates((current) => ({
                                                        ...current,
                                                        [item.id]: {
                                                          ...draft,
                                                          signed_on: event.target.value,
                                                        },
                                                      }))
                                                    }
                                                  />
                                                </label>
                                                <label className="text-xs">
                                                  Notarized on
                                                  <Input
                                                    type="date"
                                                    className="mt-1"
                                                    value={draft.notarized_on}
                                                    onChange={(event) =>
                                                      setNocPaperDates((current) => ({
                                                        ...current,
                                                        [item.id]: {
                                                          ...draft,
                                                          notarized_on: event.target.value,
                                                        },
                                                      }))
                                                    }
                                                  />
                                                </label>
                                                <Button
                                                  size="sm"
                                                  variant="outline"
                                                  disabled={saveNocPaperDates.isPending}
                                                  onClick={() =>
                                                    saveNocPaperDates.mutate({
                                                      applicationId: item.id,
                                                      signed_on: draft.signed_on,
                                                      notarized_on: draft.notarized_on,
                                                      // Omit the key when there is no NOC row:
                                                      // the mutation treats a missing key
                                                      // exactly like undefined
                                                      // (exactOptionalPropertyTypes).
                                                      ...(nocRow
                                                        ? {
                                                            existing: {
                                                              assessment_status:
                                                                nocRow.assessment_status,
                                                              recording_status:
                                                                nocRow.recording_status,
                                                              contract_value_cents:
                                                                nocRow.contract_value_cents,
                                                              threshold_amount_cents:
                                                                nocRow.threshold_amount_cents,
                                                              assessment_basis:
                                                                nocRow.assessment_basis,
                                                              threshold_source_url:
                                                                nocRow.threshold_source_url,
                                                              recording_county:
                                                                nocRow.recording_county,
                                                              instrument_number:
                                                                nocRow.instrument_number,
                                                              recorded_on: nocRow.recorded_on,
                                                              clerk_receipt_url:
                                                                nocRow.clerk_receipt_url,
                                                              notes: nocRow.notes,
                                                            },
                                                          }
                                                        : {}),
                                                    })
                                                  }
                                                >
                                                  Save NOC signing dates
                                                </Button>
                                                <p className="text-xs text-muted-foreground">
                                                  Recording (county, instrument number, date) is set
                                                  in the Notice of Commencement card below — only
                                                  after the Clerk records it.
                                                </p>
                                              </div>
                                            );
                                          })()}
                                        </div>
                                        <div>
                                          <p className="text-xs font-semibold">
                                            Roof deck nailing affidavit
                                          </p>
                                          <div className="mt-1 flex flex-wrap gap-1">
                                            {AFFIDAVIT_DOCUMENT_STEPS.map((step) => {
                                              const order = [
                                                "prepared",
                                                "signed",
                                                "notarized",
                                                "filed",
                                              ];
                                              const currentIndex = order.indexOf(
                                                affidavitStatusFor(item),
                                              );
                                              const reached =
                                                affidavitStatusFor(item) !== "not_prepared" &&
                                                order.indexOf(step.status) <= currentIndex;
                                              return (
                                                <Badge
                                                  key={step.status}
                                                  variant={reached ? "default" : "outline"}
                                                >
                                                  {step.label}
                                                </Badge>
                                              );
                                            })}
                                          </div>
                                          <p className="mt-1 text-xs text-muted-foreground">
                                            {affidavitStatusLabelFor(item)}
                                          </p>
                                          {(() => {
                                            const row = affidavitRowFor(item);
                                            const draft = affidavitDrafts[item.id] ?? {
                                              status: affidavitStatusFor(item),
                                              signed_on: row?.signed_on ?? "",
                                              notarized_on: row?.notarized_on ?? "",
                                              filed_on: row?.filed_on ?? "",
                                            };
                                            const setDraft = (patch: Partial<typeof draft>) =>
                                              setAffidavitDrafts((current) => ({
                                                ...current,
                                                [item.id]: { ...draft, ...patch },
                                              }));
                                            return (
                                              <div className="mt-2 grid gap-2">
                                                <label className="text-xs">
                                                  Status
                                                  <select
                                                    className={`${inputClass} mt-1`}
                                                    value={draft.status}
                                                    onChange={(event) =>
                                                      setDraft({
                                                        status: event.target
                                                          .value as AffidavitDocumentStatus,
                                                      })
                                                    }
                                                  >
                                                    <option value="not_prepared">
                                                      Not prepared
                                                    </option>
                                                    <option value="prepared">Prepared</option>
                                                    <option value="signed">Signed</option>
                                                    <option value="notarized">Notarized</option>
                                                    <option value="filed">
                                                      Filed with inspector
                                                    </option>
                                                  </select>
                                                </label>
                                                <label className="text-xs">
                                                  Qualifier signed on
                                                  <Input
                                                    type="date"
                                                    className="mt-1"
                                                    value={draft.signed_on}
                                                    onChange={(event) =>
                                                      setDraft({
                                                        signed_on: event.target.value,
                                                      })
                                                    }
                                                  />
                                                </label>
                                                <label className="text-xs">
                                                  Notarized on
                                                  <Input
                                                    type="date"
                                                    className="mt-1"
                                                    value={draft.notarized_on}
                                                    onChange={(event) =>
                                                      setDraft({
                                                        notarized_on: event.target.value,
                                                      })
                                                    }
                                                  />
                                                </label>
                                                <label className="text-xs">
                                                  Given to inspector on
                                                  <Input
                                                    type="date"
                                                    className="mt-1"
                                                    value={draft.filed_on}
                                                    onChange={(event) =>
                                                      setDraft({ filed_on: event.target.value })
                                                    }
                                                  />
                                                </label>
                                                <Button
                                                  size="sm"
                                                  variant="outline"
                                                  disabled={saveAffidavit.isPending}
                                                  onClick={() =>
                                                    saveAffidavit.mutate({
                                                      applicationId: item.id,
                                                      status: draft.status,
                                                      signed_on: draft.signed_on,
                                                      notarized_on: draft.notarized_on,
                                                      filed_on: draft.filed_on,
                                                      notes: row?.notes ?? "",
                                                    })
                                                  }
                                                >
                                                  Save affidavit status
                                                </Button>
                                              </div>
                                            );
                                          })()}
                                        </div>
                                      </div>
                                      <p className="mt-3 rounded-md bg-muted p-2 text-xs">
                                        How notarizing works: a licensed Florida notary watches the
                                        owner sign the Notice of Commencement and the qualifier sign
                                        the affidavit — in person, or by video with a Florida remote
                                        online notary. The CRM fills in the papers and tracks each
                                        step; it cannot notarize. After notarizing, record the
                                        Notice of Commencement with the Clerk of Court and post a
                                        certified copy at the job site before the first inspection.
                                      </p>
                                      {catalogApprovalsFor(item).length > 0 && (
                                        <div className="mt-3">
                                          <p className="text-xs font-semibold">
                                            Approval numbers from your materials catalog
                                          </p>
                                          <ul className="mt-1 list-disc pl-5 text-xs">
                                            {catalogApprovalsFor(item).map((reference) => (
                                              <li
                                                key={`${reference.kind}-${reference.number}-${reference.item}`}
                                              >
                                                {reference.kind === "miami_dade_noa"
                                                  ? "Miami-Dade NOA"
                                                  : "Florida approval"}{" "}
                                                {reference.number} — {reference.item} (
                                                {reference.system})
                                              </li>
                                            ))}
                                          </ul>
                                          <p className="mt-1 text-xs text-muted-foreground">
                                            These come from the catalog, not the official register.
                                            Check the number in the official search above, then add
                                            it to the product approvals below to verify it.
                                          </p>
                                        </div>
                                      )}
                                    </div>

                                    <div>
                                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                        Status actions
                                      </p>
                                      <div className="flex flex-wrap gap-2">
                                        {canGo("ready_to_submit") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={transitionStatus.isPending}
                                            onClick={() => handleMarkReady(item)}
                                          >
                                            Mark ready
                                          </Button>
                                        )}
                                        {canGo("submitted") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={markSubmitted.isPending}
                                            onClick={() => markSubmitted.mutate(item.id)}
                                          >
                                            {currentStatus === "corrections_needed"
                                              ? "Resubmit"
                                              : "Record submitted"}
                                          </Button>
                                        )}
                                        {canGo("under_review") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={transitionStatus.isPending}
                                            onClick={() =>
                                              transitionStatus.mutate({
                                                id: item.id,
                                                to: "under_review",
                                              })
                                            }
                                          >
                                            Mark under review
                                          </Button>
                                        )}
                                        {canGo("dry_in_inspection") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={transitionStatus.isPending}
                                            onClick={() =>
                                              transitionStatus.mutate({
                                                id: item.id,
                                                to: "dry_in_inspection",
                                              })
                                            }
                                          >
                                            Advance to Dry-In Inspection
                                          </Button>
                                        )}
                                        {canGo("in_progress_inspection") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={transitionStatus.isPending}
                                            onClick={() =>
                                              transitionStatus.mutate({
                                                id: item.id,
                                                to: "in_progress_inspection",
                                              })
                                            }
                                          >
                                            Advance to In-Progress Inspection
                                          </Button>
                                        )}
                                        {canGo("final_inspection") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={transitionStatus.isPending}
                                            onClick={() =>
                                              transitionStatus.mutate({
                                                id: item.id,
                                                to: "final_inspection",
                                              })
                                            }
                                          >
                                            Advance to Final Inspection
                                          </Button>
                                        )}
                                        {canGo("closed") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={transitionStatus.isPending}
                                            onClick={() =>
                                              transitionStatus.mutate({ id: item.id, to: "closed" })
                                            }
                                          >
                                            Close permit
                                          </Button>
                                        )}
                                        {canGo("expired") && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={transitionStatus.isPending}
                                            onClick={() =>
                                              transitionStatus.mutate({
                                                id: item.id,
                                                to: "expired",
                                              })
                                            }
                                          >
                                            Mark expired
                                          </Button>
                                        )}
                                        {canGo("cancelled") && (
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled={transitionStatus.isPending}
                                            onClick={() => setCancelConfirmId(item.id)}
                                          >
                                            Cancel permit
                                          </Button>
                                        )}
                                      </div>
                                      {canGo("corrections_needed") && (
                                        <div className="mt-2 flex max-w-xl flex-col gap-2">
                                          <Input
                                            aria-label="Correction details from the reviewer"
                                            placeholder="Correction details from the reviewer (required)"
                                            value={correctionNotes[item.id] ?? ""}
                                            onChange={(event) =>
                                              setCorrectionNotes((current) => ({
                                                ...current,
                                                [item.id]: event.target.value,
                                              }))
                                            }
                                            maxLength={4000}
                                          />
                                          <div>
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              disabled={
                                                !correctionNotes[item.id]?.trim() ||
                                                transitionStatus.isPending
                                              }
                                              onClick={() =>
                                                transitionStatus.mutate({
                                                  id: item.id,
                                                  to: "corrections_needed",
                                                  correctionsNote:
                                                    correctionNotes[item.id]?.trim() ?? "",
                                                })
                                              }
                                            >
                                              Mark corrections needed
                                            </Button>
                                          </div>
                                        </div>
                                      )}
                                      {canGo("issued") && (
                                        <div className="mt-2 flex max-w-xl flex-col gap-2">
                                          <Input
                                            aria-label="Official permit issue date"
                                            type="date"
                                            value={issuanceDates[item.id] ?? ""}
                                            onChange={(event) =>
                                              setIssuanceDates((current) => ({
                                                ...current,
                                                [item.id]: event.target.value,
                                              }))
                                            }
                                          />
                                          <div>
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              disabled={
                                                !issuanceDates[item.id] ||
                                                !item.permit_number?.trim() ||
                                                !item.submitted_at ||
                                                recordIssuance.isPending
                                              }
                                              onClick={() =>
                                                recordIssuance.mutate({
                                                  id: item.id,
                                                  issuedAt: issuanceDates[item.id] ?? "",
                                                })
                                              }
                                            >
                                              Record issued
                                            </Button>
                                            <span className="ml-2 text-xs text-muted-foreground">
                                              Requires the official permit number (saved in the
                                              register), a recorded submission, and the issue date
                                              from the official document.
                                            </span>
                                          </div>
                                        </div>
                                      )}
                                      {canGo("rejected") && (
                                        <div className="mt-2 flex max-w-xl flex-col gap-2">
                                          <Input
                                            aria-label="Municipal rejection reason"
                                            placeholder="Reason if rejected"
                                            value={rejectionReasons[item.id] ?? ""}
                                            onChange={(event) =>
                                              setRejectionReasons((current) => ({
                                                ...current,
                                                [item.id]: event.target.value,
                                              }))
                                            }
                                            maxLength={4000}
                                          />
                                          <div>
                                            <Button
                                              size="sm"
                                              variant="destructive"
                                              disabled={
                                                !rejectionReasons[item.id]?.trim() ||
                                                recordRejection.isPending
                                              }
                                              onClick={() =>
                                                recordRejection.mutate({
                                                  id: item.id,
                                                  reason: rejectionReasons[item.id] ?? "",
                                                })
                                              }
                                            >
                                              Record rejection
                                            </Button>
                                          </div>
                                        </div>
                                      )}
                                    </div>

                                    <div>
                                      {editingId === item.id ? (
                                        <form
                                          className="grid gap-3 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3"
                                          onSubmit={(event) => {
                                            event.preventDefault();
                                            saveEdit.mutate(item.id);
                                          }}
                                        >
                                          <p className="text-sm font-medium sm:col-span-2 lg:col-span-3">
                                            Edit permit application
                                          </p>
                                          {(
                                            [
                                              [
                                                "jurisdiction_name",
                                                "Jurisdiction name",
                                                "text",
                                                160,
                                              ],
                                              [
                                                "contract_value_dollars",
                                                "Contract value (USD)",
                                                "number",
                                                undefined,
                                              ],
                                              ["owner_name", "Owner name", "text", 160],
                                              ["owner_email", "Owner email", "text", 254],
                                              ["owner_phone", "Owner phone", "text", 40],
                                              [
                                                "owner_mailing_address",
                                                "Owner mailing address",
                                                "text",
                                                400,
                                              ],
                                              ["folio_number", "Property folio", "text", 80],
                                            ] as const
                                          ).map(([field, label, type, maxLength]) => (
                                            <EditTextField
                                              key={field}
                                              field={field}
                                              label={label}
                                              type={type}
                                              maxLength={maxLength}
                                              draft={editDraft}
                                              onChange={(name, value) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  [name]: value,
                                                }))
                                              }
                                            />
                                          ))}
                                          <div>
                                            <label className={labelClass}>Underlayment</label>
                                            <select
                                              className={inputClass}
                                              aria-label="Underlayment"
                                              value={editDraft.underlayment ?? ""}
                                              onChange={(event) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  underlayment: event.target.value,
                                                }))
                                              }
                                            >
                                              <option value="">Not chosen yet</option>
                                              {selectOptionsWithLegacy(
                                                underlaymentOptions,
                                                editDraft.underlayment,
                                              ).map((name) => (
                                                <option key={name} value={name}>
                                                  {name}
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                          <div>
                                            <label className={labelClass}>Attachment method</label>
                                            <select
                                              className={inputClass}
                                              aria-label="Attachment method"
                                              value={editDraft.attachment_method ?? ""}
                                              onChange={(event) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  attachment_method: event.target.value,
                                                }))
                                              }
                                            >
                                              <option value="">Not chosen yet</option>
                                              {selectOptionsWithLegacy(
                                                attachmentOptions,
                                                editDraft.attachment_method,
                                              ).map((name) => (
                                                <option key={name} value={name}>
                                                  {name}
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                          <div>
                                            <label className={labelClass}>Permit type</label>
                                            <select
                                              className={inputClass}
                                              value={editDraft.permit_type ?? ""}
                                              onChange={(event) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  permit_type: event.target.value,
                                                }))
                                              }
                                            >
                                              {selectOptionsWithLegacy(
                                                PERMIT_TYPES,
                                                editDraft.permit_type,
                                              ).map((type) => (
                                                <option key={type} value={type}>
                                                  {type}
                                                </option>
                                              ))}
                                            </select>
                                            {editDraft.permit_type === "Other" ? (
                                              <Input
                                                className="mt-2"
                                                value={editPermitTypeOther}
                                                onChange={(event) =>
                                                  setEditPermitTypeOther(event.target.value)
                                                }
                                                placeholder="Describe the permit type"
                                                maxLength={120}
                                              />
                                            ) : null}
                                          </div>
                                          <fieldset className="rounded-md border border-dashed p-3 sm:col-span-2 lg:col-span-3">
                                            <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                              From the city — after you file
                                            </legend>
                                            <p className="mb-3 text-xs text-muted-foreground">
                                              The city gives you these when you submit. Leave blank
                                              for now.
                                            </p>
                                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                                              {(
                                                [
                                                  ["permit_number", "Permit number", "text", 120],
                                                  ["process_number", "Process number", "text", 120],
                                                  [
                                                    "fee_dollars",
                                                    "Permit fee (USD)",
                                                    "number",
                                                    undefined,
                                                  ],
                                                  [
                                                    "expires_at",
                                                    "Expiration date",
                                                    "date",
                                                    undefined,
                                                  ],
                                                ] as const
                                              ).map(([field, label, type, maxLength]) => (
                                                <EditTextField
                                                  key={field}
                                                  field={field}
                                                  label={label}
                                                  type={type}
                                                  maxLength={maxLength}
                                                  draft={editDraft}
                                                  onChange={(name, value) =>
                                                    setEditDraft((current) => ({
                                                      ...current,
                                                      [name]: value,
                                                    }))
                                                  }
                                                />
                                              ))}
                                            </div>
                                          </fieldset>
                                          <div>
                                            <label className={labelClass}>
                                              Jurisdiction record
                                            </label>
                                            <select
                                              className={inputClass}
                                              value={editDraft.jurisdiction_id ?? ""}
                                              onChange={(event) => {
                                                const record = jurisdictions.find(
                                                  (entry) => entry.id === event.target.value,
                                                );
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  jurisdiction_id: event.target.value,
                                                  ...(record
                                                    ? {
                                                        jurisdiction_name: `${record.municipality}, ${record.county} County`,
                                                      }
                                                    : {}),
                                                }));
                                              }}
                                            >
                                              <option value="">None</option>
                                              {jurisdictions.map((record) => (
                                                <option key={record.id} value={record.id}>
                                                  {record.municipality}, {record.county} County
                                                  {record.company_id ? " (your override)" : ""}
                                                </option>
                                              ))}
                                            </select>
                                            {portalUrlFor(item) ? (
                                              <p className="mt-1 text-xs text-muted-foreground">
                                                Filing portal:{" "}
                                                <a
                                                  className="text-primary underline"
                                                  href={portalUrlFor(item)}
                                                  target="_blank"
                                                  rel="noreferrer"
                                                >
                                                  {jurisdictionRecordFor(item)?.portal_name ||
                                                    "Official portal"}
                                                </a>{" "}
                                                (from{" "}
                                                {item.portal_url?.trim()
                                                  ? "this permit record"
                                                  : "the jurisdiction record"}
                                                )
                                              </p>
                                            ) : (
                                              <p className="mt-1 text-xs text-muted-foreground">
                                                No portal is recorded for this permit or its
                                                jurisdiction.
                                              </p>
                                            )}
                                          </div>
                                          <div>
                                            <label className={labelClass}>Roof system</label>
                                            <select
                                              className={inputClass}
                                              value={editDraft.roof_system ?? ""}
                                              onChange={(event) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  roof_system: event.target.value,
                                                }))
                                              }
                                            >
                                              <option value="">Not recorded</option>
                                              {DB_ROOF_SYSTEMS.map((system) => (
                                                <option key={system} value={system}>
                                                  {system}
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                          <div className="sm:col-span-2 lg:col-span-3">
                                            <label className={labelClass}>Legal description</label>
                                            <textarea
                                              className="min-h-16 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                                              value={editDraft.legal_description ?? ""}
                                              onChange={(event) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  legal_description: event.target.value,
                                                }))
                                              }
                                              maxLength={4000}
                                            />
                                          </div>
                                          <div className="sm:col-span-2 lg:col-span-3">
                                            <label className={labelClass}>Corrections note</label>
                                            <textarea
                                              className="min-h-12 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                                              value={editDraft.corrections_note ?? ""}
                                              onChange={(event) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  corrections_note: event.target.value,
                                                }))
                                              }
                                              maxLength={4000}
                                            />
                                          </div>
                                          <div className="sm:col-span-2 lg:col-span-3">
                                            <label className={labelClass}>Notes</label>
                                            <textarea
                                              className="min-h-12 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                                              value={editDraft.notes ?? ""}
                                              onChange={(event) =>
                                                setEditDraft((current) => ({
                                                  ...current,
                                                  notes: event.target.value,
                                                }))
                                              }
                                              maxLength={10000}
                                            />
                                          </div>
                                          <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
                                            <Button
                                              type="submit"
                                              size="sm"
                                              disabled={saveEdit.isPending}
                                            >
                                              {saveEdit.isPending
                                                ? "Saving…"
                                                : "Save application details"}
                                            </Button>
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="ghost"
                                              onClick={() => setEditingId("")}
                                            >
                                              Cancel
                                            </Button>
                                          </div>
                                        </form>
                                      ) : (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => startEdit(item)}
                                        >
                                          <Pencil className="mr-1 size-3.5" /> Edit details
                                        </Button>
                                      )}
                                    </div>

                                    <div>
                                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                        History
                                      </p>
                                      <p className="text-xs text-muted-foreground">
                                        Created {localDateTime(item.created_at)} · Last updated{" "}
                                        {localDateTime(item.updated_at)}
                                        {item.submitted_at
                                          ? ` · Submitted ${localDateTime(item.submitted_at)}`
                                          : ""}
                                        {item.issued_at
                                          ? ` · Issued ${localDateTime(item.issued_at)}`
                                          : ""}
                                      </p>
                                      {auditForItem.length === 0 ? (
                                        <p className="mt-1 text-xs text-muted-foreground">
                                          No history recorded for this permit yet.
                                        </p>
                                      ) : (
                                        <ul className="mt-1 space-y-1 text-xs">
                                          {auditForItem.map((entry) => (
                                            <li key={entry.id}>
                                              <span className="font-medium">
                                                {auditSummary(entry)}
                                              </span>{" "}
                                              <span className="text-muted-foreground">
                                                — {localDateTime(entry.created_at)}
                                              </span>
                                            </li>
                                          ))}
                                        </ul>
                                      )}
                                    </div>

                                    <div>
                                      <Button
                                        size="sm"
                                        variant="destructive"
                                        disabled={deleteApplication.isPending}
                                        onClick={() => setDeleteConfirmId(item.id)}
                                      >
                                        <Trash2 className="mr-1 size-3.5" /> Delete application
                                      </Button>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">NOA / Florida Product Approval register</CardTitle>
              <CardDescription>
                Keep the exact product approvals attached to each permit here. An approval number by
                itself does not prove it covers your assembly, your design pressures, or how you
                install it. Official searches:{" "}
                <a
                  className="text-primary underline"
                  href="https://www.miamidade.gov/global/economy/board-and-code/product-approval.page"
                  target="_blank"
                  rel="noreferrer"
                >
                  Miami-Dade NOA
                </a>{" "}
                ·{" "}
                <a
                  className="text-primary underline"
                  href="https://floridabuilding.org/pr/pr_app_srch.aspx"
                  target="_blank"
                  rel="noreferrer"
                >
                  Florida Product Approval
                </a>
                .
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  createProductApproval.mutate();
                }}
              >
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="approval-application">
                    Permit application
                  </label>
                  <select
                    id="approval-application"
                    className={inputClass}
                    value={approvalApplicationId}
                    onChange={(event) => setApprovalApplicationId(event.target.value)}
                    required
                  >
                    <option value="">Choose application…</option>
                    {applications.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.jurisdiction_name} — {item.permit_type}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-kind">
                    Approval type
                  </label>
                  <select
                    id="approval-kind"
                    className={inputClass}
                    value={approvalKind}
                    onChange={(event) => setApprovalKind(event.target.value as typeof approvalKind)}
                  >
                    <option value="miami_dade_noa">Miami-Dade NOA</option>
                    <option value="florida_product_approval">Florida Product Approval</option>
                    <option value="ul_listing">UL listing</option>
                    <option value="fire_directory">Fire Directory</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-number">
                    Approval / NOA number
                  </label>
                  <Input
                    id="approval-number"
                    value={approvalNumber}
                    onChange={(event) => setApprovalNumber(event.target.value)}
                    maxLength={120}
                    required
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-manufacturer">
                    Manufacturer
                  </label>
                  <Input
                    id="approval-manufacturer"
                    value={approvalManufacturer}
                    onChange={(event) => setApprovalManufacturer(event.target.value)}
                    maxLength={160}
                    required
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-product">
                    Product / assembly name
                  </label>
                  <Input
                    id="approval-product"
                    value={approvalProductName}
                    onChange={(event) => setApprovalProductName(event.target.value)}
                    maxLength={200}
                    required
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-expiry">
                    Expiration date (if shown)
                  </label>
                  <Input
                    id="approval-expiry"
                    type="date"
                    value={approvalExpiry}
                    onChange={(event) => setApprovalExpiry(event.target.value)}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-hvhz">
                    HVHZ scope
                  </label>
                  <select
                    id="approval-hvhz"
                    className={inputClass}
                    value={approvalHvhz}
                    onChange={(event) => setApprovalHvhz(event.target.value as typeof approvalHvhz)}
                  >
                    <option value="unknown">Not checked</option>
                    <option value="yes">Confirmed in approval</option>
                    <option value="no">Not HVHZ approved</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="approval-source">
                    Official approval source URL
                  </label>
                  <Input
                    id="approval-source"
                    type="url"
                    placeholder="https://..."
                    value={approvalSourceUrl}
                    onChange={(event) => setApprovalSourceUrl(event.target.value)}
                    maxLength={2048}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-code-edition">
                    Code edition stated by approval source
                  </label>
                  <select
                    id="approval-code-edition"
                    className={inputClass}
                    value={approvalCodeEdition}
                    onChange={(event) =>
                      setApprovalCodeEdition(event.target.value as typeof approvalCodeEdition)
                    }
                  >
                    <option value="unknown">Unknown / not stated</option>
                    <option value="2023_8th">Florida Building Code 8th Edition (2023)</option>
                    <option value="2026_9th">Florida Building Code 9th Edition (2026)</option>
                    <option value="legacy">Legacy / earlier edition</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-code-source">
                    Code edition source URL
                  </label>
                  <Input
                    id="approval-code-source"
                    type="url"
                    value={approvalCodeEditionSource}
                    onChange={(event) => setApprovalCodeEditionSource(event.target.value)}
                    maxLength={2048}
                    placeholder="Required when an edition is selected"
                    required={approvalCodeEdition !== "unknown"}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="approval-code-notes">
                    Code edition review notes
                  </label>
                  <Input
                    id="approval-code-notes"
                    value={approvalCodeEditionNotes}
                    onChange={(event) => setApprovalCodeEditionNotes(event.target.value)}
                    maxLength={2000}
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    type="submit"
                    disabled={
                      !approvalApplicationId ||
                      !approvalNumber.trim() ||
                      !approvalManufacturer.trim() ||
                      !approvalProductName.trim() ||
                      createProductApproval.isPending
                    }
                  >
                    {createProductApproval.isPending ? "Saving…" : "Add approval reference"}
                  </Button>
                </div>
              </form>
              <div className="space-y-2">
                {approvals.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No product approval references recorded yet.
                  </p>
                ) : (
                  approvals.map((item) => {
                    const app = applications.find(
                      (candidate) => candidate.id === item.permit_application_id,
                    );
                    const expired =
                      !!item.expires_on && item.expires_on < new Date().toISOString().slice(0, 10);
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3"
                      >
                        <div className="min-w-0">
                          <div className="font-medium">
                            {item.approval_number} · {item.product_name}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {item.manufacturer} · {String(item.approval_kind).replaceAll("_", " ")}{" "}
                            · {app?.jurisdiction_name ?? "Permit"}
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            HVHZ:{" "}
                            {item.hvhz_status === "yes"
                              ? "Yes"
                              : item.hvhz_status === "no"
                                ? "No"
                                : "Not verified"}{" "}
                            · Code edition:{" "}
                            {String(item.code_edition ?? "unknown").replaceAll("_", " ")} · Expires:{" "}
                            {item.expires_on ?? "Not stated"}
                          </div>
                          {item.source_url && (
                            <a
                              className="text-xs text-primary underline"
                              href={item.source_url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Open approval source
                            </a>
                          )}{" "}
                          {item.code_edition_source_url && (
                            <a
                              className="ml-2 text-xs text-primary underline"
                              href={item.code_edition_source_url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Code edition source
                            </a>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge
                            variant={
                              item.approval_status === "verified" && !expired
                                ? "default"
                                : "secondary"
                            }
                          >
                            {expired ? "expired by date" : String(item.approval_status)}
                          </Badge>
                          {item.approval_status === "unverified" && !expired && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={verifyProductApproval.isPending}
                              onClick={() => verifyProductApproval.mutate(item.id)}
                            >
                              Record verified
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={deleteApproval.isPending}
                            onClick={() => setDeleteApprovalConfirmId(item.id)}
                          >
                            <Trash2 className="mr-1 size-3.5" /> Delete
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Marking an approval "verified" is our own internal record. Before you submit, check
                the official NOA / Florida Product Approval for the current status, whether it
                applies in the HVHZ, the code edition, the approved assembly, design-pressure
                limits, and installation details. A code-edition label by itself does not prove the
                approval fits your job. Save the approval PDF in the permit's private documents.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Notice of Commencement (NOC) tracking</CardTitle>
              <CardDescription>
                Record the current threshold for the city or county in charge, and the Clerk's proof
                that the NOC was recorded. The CRM does not decide whether an NOC is legally
                required — you do.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveNoc.mutate();
                }}
              >
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="noc-application">
                    Permit application
                  </label>
                  <select
                    id="noc-application"
                    className={inputClass}
                    value={nocApplicationId}
                    onChange={(event) => {
                      const applicationId = event.target.value;
                      setNocApplicationId(applicationId);
                      const application = applications.find((item) => item.id === applicationId);
                      if (!application) return;
                      const existing = nocTracking.find(
                        (item) => item.permit_application_id === applicationId,
                      );
                      if (existing) {
                        setNocAssessment(existing.assessment_status as typeof nocAssessment);
                        setNocRecording(existing.recording_status as typeof nocRecording);
                        setNocContractValue(centsToDollars(existing.contract_value_cents));
                        setNocThreshold(centsToDollars(existing.threshold_amount_cents));
                        setNocBasis(existing.assessment_basis ?? "");
                        setNocSourceUrl(existing.threshold_source_url ?? "");
                        setNocCounty(existing.recording_county ?? "");
                        setNocInstrument(existing.instrument_number ?? "");
                        setNocRecordedOn(existing.recorded_on ?? "");
                        setNocClerkUrl(existing.clerk_receipt_url ?? "");
                        setNocNotes(existing.notes ?? "");
                        return;
                      }
                      // Prefill for a new NOC record: contract value from the
                      // application, threshold from its jurisdiction record
                      // (fallback $5,000), and the statutory screening basis —
                      // all remain editable, staff-confirmed fields.
                      if (application.contract_value_cents != null)
                        setNocContractValue(centsToDollars(application.contract_value_cents));
                      const record = jurisdictionRecordFor(application);
                      setNocThreshold(record ? centsToDollars(record.noc_threshold_cents) : "5000");
                      if (!nocBasis.trim()) setNocBasis(NOC_DEFAULT_BASIS);
                      if (!nocSourceUrl.trim()) setNocSourceUrl(NOC_DEFAULT_SOURCE_URL);
                    }}
                    required
                  >
                    <option value="">Choose application…</option>
                    {applications.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.jurisdiction_name} — {item.permit_type}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-assessment">
                    NOC requirement assessment
                  </label>
                  <select
                    id="noc-assessment"
                    className={inputClass}
                    value={nocAssessment}
                    onChange={(event) =>
                      setNocAssessment(event.target.value as typeof nocAssessment)
                    }
                  >
                    <option value="not_assessed">Not assessed</option>
                    <option value="required">Required (confirmed from source)</option>
                    <option value="not_required">Not required (confirmed)</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-contract">
                    Contract value (USD)
                  </label>
                  <Input
                    id="noc-contract"
                    type="number"
                    min="0"
                    step="0.01"
                    value={nocContractValue}
                    onChange={(event) => setNocContractValue(event.target.value)}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-threshold">
                    Verified NOC threshold (USD)
                  </label>
                  <Input
                    id="noc-threshold"
                    type="number"
                    min="0"
                    step="0.01"
                    value={nocThreshold}
                    onChange={(event) => setNocThreshold(event.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="noc-basis">
                    Assessment basis / current jurisdiction instructions
                  </label>
                  <Input
                    id="noc-basis"
                    value={nocBasis}
                    onChange={(event) => setNocBasis(event.target.value)}
                    maxLength={3000}
                    placeholder="Write down the exact source and how it applies. Do not rely on a generic threshold."
                    required={nocAssessment !== "not_assessed"}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-source">
                    Official threshold source URL
                  </label>
                  <Input
                    id="noc-source"
                    type="url"
                    value={nocSourceUrl}
                    onChange={(event) => setNocSourceUrl(event.target.value)}
                    maxLength={2048}
                    placeholder="https://..."
                    required={nocAssessment !== "not_assessed"}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-recording-status">
                    Recording status
                  </label>
                  <select
                    id="noc-recording-status"
                    className={inputClass}
                    value={nocRecording}
                    onChange={(event) => setNocRecording(event.target.value as typeof nocRecording)}
                  >
                    <option value="not_started">Not started</option>
                    <option value="draft">Draft prepared</option>
                    <option value="recorded">Recorded by Clerk</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-county">
                    Recording county
                  </label>
                  <Input
                    id="noc-county"
                    value={nocCounty}
                    onChange={(event) => setNocCounty(event.target.value)}
                    maxLength={100}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-instrument">
                    Official instrument / book-page number
                  </label>
                  <Input
                    id="noc-instrument"
                    value={nocInstrument}
                    onChange={(event) => setNocInstrument(event.target.value)}
                    maxLength={120}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-date">
                    Recorded date
                  </label>
                  <Input
                    id="noc-date"
                    type="date"
                    value={nocRecordedOn}
                    onChange={(event) => setNocRecordedOn(event.target.value)}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="noc-clerk-url">
                    Clerk receipt / official record URL
                  </label>
                  <Input
                    id="noc-clerk-url"
                    type="url"
                    value={nocClerkUrl}
                    onChange={(event) => setNocClerkUrl(event.target.value)}
                    maxLength={2048}
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className={labelClass} htmlFor="noc-notes">
                    Notes
                  </label>
                  <Input
                    id="noc-notes"
                    value={nocNotes}
                    onChange={(event) => setNocNotes(event.target.value)}
                    maxLength={4000}
                  />
                </div>
                <div>
                  <Button
                    type="submit"
                    disabled={
                      !nocApplicationId ||
                      (nocAssessment === "required" &&
                        (!nocBasis.trim() ||
                          !nocSourceUrl.trim() ||
                          nocContractValue.trim() === "" ||
                          nocThreshold.trim() === "")) ||
                      (nocAssessment === "not_required" &&
                        (!nocBasis.trim() || !nocSourceUrl.trim())) ||
                      (nocContractValue.trim() !== "" &&
                        (!Number.isFinite(Number(nocContractValue)) ||
                          Number(nocContractValue) < 0)) ||
                      (nocThreshold.trim() !== "" &&
                        (!Number.isFinite(Number(nocThreshold)) || Number(nocThreshold) < 0)) ||
                      saveNoc.isPending
                    }
                  >
                    {saveNoc.isPending ? "Saving…" : "Save NOC tracking"}
                  </Button>
                </div>
              </form>
              <div className="space-y-2">
                {nocTracking.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No NOC assessments recorded yet.</p>
                ) : (
                  nocTracking.map((item) => {
                    const app = applications.find(
                      (candidate) => candidate.id === item.permit_application_id,
                    );
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3"
                      >
                        <div>
                          <div className="font-medium">
                            {app?.jurisdiction_name ?? "Permit"} ·{" "}
                            {app?.permit_type ?? "Application"}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            Requirement: {String(item.assessment_status).replaceAll("_", " ")} ·
                            Recording: {String(item.recording_status).replaceAll("_", " ")}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            Instrument: {item.instrument_number ?? "Not recorded"} · Date:{" "}
                            {item.recorded_on ?? "—"} · County: {item.recording_county || "—"}
                          </div>
                          {item.threshold_source_url && (
                            <a
                              className="text-xs text-primary underline"
                              href={item.threshold_source_url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Open threshold source
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Thresholds and exemptions change by city and county, project type, and current law.
                Write down the official source and why you decided an NOC is (or is not) required.
                Mark “Recorded by Clerk” only after you get the Clerk's official recording proof.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Inspection register</CardTitle>
              <CardDescription>
                {inspections.length} recorded inspection{inspections.length === 1 ? "" : "s"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {inspections.length === 0 ? (
                <p className="py-5 text-sm text-muted-foreground">
                  No inspection requests recorded yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {inspections.map((item) => {
                    const application = applications.find(
                      (candidate) => candidate.id === item.application_id,
                    );
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                      >
                        <div>
                          <div className="font-medium">{item.inspection_type}</div>
                          <div className="text-xs text-muted-foreground">
                            {application?.jurisdiction_name ?? "Permit"} ·{" "}
                            {localDateTime(item.scheduled_at)}
                          </div>
                          <div className="mt-1">
                            <Badge variant="secondary">
                              {String(item.scheduling_status).replaceAll("_", " ")}
                            </Badge>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <Input
                              aria-label="Municipal inspection confirmation number"
                              placeholder="Confirmation number (optional)"
                              className="h-8 w-56"
                              value={
                                inspectionConfirmations[item.id] ?? item.confirmation_number ?? ""
                              }
                              onChange={(event) =>
                                setInspectionConfirmations((current) => ({
                                  ...current,
                                  [item.id]: event.target.value,
                                }))
                              }
                              maxLength={120}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={saveInspectionConfirmation.isPending}
                              onClick={() =>
                                saveInspectionConfirmation.mutate({
                                  id: item.id,
                                  confirmationNumber:
                                    inspectionConfirmations[item.id] ??
                                    item.confirmation_number ??
                                    "",
                                })
                              }
                            >
                              Save confirmation
                            </Button>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {item.scheduling_status === "requested" && (
                            <div className="flex flex-wrap items-center gap-2">
                              <Input
                                aria-label="Confirmed inspection date and time"
                                type="datetime-local"
                                className="h-8 w-48"
                                value={scheduleDates[item.id] ?? ""}
                                onChange={(event) =>
                                  setScheduleDates((current) => ({
                                    ...current,
                                    [item.id]: event.target.value,
                                  }))
                                }
                              />
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!scheduleDates[item.id]}
                                onClick={() =>
                                  updateInspectionStatus.mutate({
                                    id: item.id,
                                    status: "scheduled",
                                    scheduledAt: scheduleDates[item.id] ?? "",
                                  })
                                }
                              >
                                Confirm scheduled
                              </Button>
                            </div>
                          )}
                          {item.scheduling_status === "scheduled" && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  updateInspectionStatus.mutate({ id: item.id, status: "passed" })
                                }
                              >
                                Passed
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  updateInspectionStatus.mutate({ id: item.id, status: "failed" })
                                }
                              >
                                Failed
                              </Button>
                            </>
                          )}
                          {!["passed", "failed", "cancelled"].includes(item.scheduling_status) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                updateInspectionStatus.mutate({ id: item.id, status: "cancelled" })
                              }
                            >
                              Cancel
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={deleteInspection.isPending}
                            onClick={() => setDeleteInspectionConfirmId(item.id)}
                          >
                            <Trash2 className="mr-1 size-3.5" /> Delete
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">
            Important: “Record submitted,” “Mark scheduled,” and inspection results are updates you
            type into the CRM by hand. They do not contact the city's portal and do not check the
            city's records. Add the official permit number, confirmation number, and documents once
            you receive them.
          </p>
        </>
      )}
      {/* Delete confirmation is an in-app dialog, not window.confirm: the
          native dialog never appeared in the live walkthrough (native modal
          dialogs are suppressed in embedded webviews), which left the old
          button a dead end — no prompt, no deletion, no feedback. */}
      <Dialog
        open={deleteConfirmId !== ""}
        onOpenChange={(open) => {
          if (!open && !deleteApplication.isPending) setDeleteConfirmId("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this permit application?</DialogTitle>
            <DialogDescription>
              {(() => {
                const target = applications.find((item) => item.id === deleteConfirmId);
                const label = target
                  ? `${target.permit_type} — ${target.jurisdiction_name ?? "jurisdiction not recorded"}${target.permit_number ? ` — permit ${target.permit_number}` : ""}`
                  : "This permit application";
                return `${label} will be permanently deleted. Its inspections are deleted with it. The audit history keeps a deletion record. This cannot be undone.`;
              })()}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={deleteApplication.isPending}
              onClick={() => setDeleteConfirmId("")}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteApplication.isPending || deleteConfirmId === ""}
              onClick={() => deleteApplication.mutate(deleteConfirmId)}
            >
              <Trash2 className="mr-1 size-3.5" />
              {deleteApplication.isPending ? "Deleting…" : "Delete application"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {/* The confirmations below are in-app dialogs for the same reason as
          the delete confirmation above: window.confirm never appears in
          embedded webviews, so every control that relied on it was a dead
          end there. */}
      <Dialog
        open={cancelConfirmId !== ""}
        onOpenChange={(open) => {
          if (!open && !transitionStatus.isPending) setCancelConfirmId("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel this permit application?</DialogTitle>
            <DialogDescription>
              {(() => {
                const target = applications.find((item) => item.id === cancelConfirmId);
                const label = target
                  ? `${target.permit_type} — ${target.jurisdiction_name ?? "jurisdiction not recorded"}${target.permit_number ? ` — permit ${target.permit_number}` : ""}`
                  : "This permit application";
                return `${label} will be recorded as cancelled. This cannot be undone here.`;
              })()}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={transitionStatus.isPending}
              onClick={() => setCancelConfirmId("")}
            >
              Keep permit
            </Button>
            <Button
              variant="destructive"
              disabled={transitionStatus.isPending || cancelConfirmId === ""}
              onClick={() => transitionStatus.mutate({ id: cancelConfirmId, to: "cancelled" })}
            >
              {transitionStatus.isPending ? "Cancelling…" : "Cancel permit"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={deleteJurisdictionConfirmId !== ""}
        onOpenChange={(open) => {
          if (!open && !deleteJurisdiction.isPending) setDeleteJurisdictionConfirmId("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this jurisdiction override?</DialogTitle>
            <DialogDescription>
              {(() => {
                const target = jurisdictions.find(
                  (record) => record.id === deleteJurisdictionConfirmId,
                );
                return target
                  ? `Your jurisdiction override for ${target.municipality}, ${target.county} County will be deleted. Shared records are not affected.`
                  : "This jurisdiction override will be deleted. Shared records are not affected.";
              })()}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={deleteJurisdiction.isPending}
              onClick={() => setDeleteJurisdictionConfirmId("")}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteJurisdiction.isPending || deleteJurisdictionConfirmId === ""}
              onClick={() => deleteJurisdiction.mutate(deleteJurisdictionConfirmId)}
            >
              <Trash2 className="mr-1 size-3.5" />
              {deleteJurisdiction.isPending ? "Deleting…" : "Delete override"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={deleteApprovalConfirmId !== ""}
        onOpenChange={(open) => {
          if (!open && !deleteApproval.isPending) setDeleteApprovalConfirmId("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this product approval record?</DialogTitle>
            <DialogDescription>
              {(() => {
                const target = approvals.find((item) => item.id === deleteApprovalConfirmId);
                return target
                  ? `The product approval record ${target.approval_number} (${target.product_name}) will be permanently deleted. This cannot be undone.`
                  : "This product approval record will be permanently deleted. This cannot be undone.";
              })()}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={deleteApproval.isPending}
              onClick={() => setDeleteApprovalConfirmId("")}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteApproval.isPending || deleteApprovalConfirmId === ""}
              onClick={() => deleteApproval.mutate(deleteApprovalConfirmId)}
            >
              <Trash2 className="mr-1 size-3.5" />
              {deleteApproval.isPending ? "Deleting…" : "Delete approval record"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={deleteInspectionConfirmId !== ""}
        onOpenChange={(open) => {
          if (!open && !deleteInspection.isPending) setDeleteInspectionConfirmId("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this inspection record?</DialogTitle>
            <DialogDescription>
              {(() => {
                const target = inspections.find((item) => item.id === deleteInspectionConfirmId);
                return target
                  ? `The ${target.inspection_type} inspection record will be permanently deleted. This cannot be undone.`
                  : "This inspection record will be permanently deleted. This cannot be undone.";
              })()}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={deleteInspection.isPending}
              onClick={() => setDeleteInspectionConfirmId("")}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteInspection.isPending || deleteInspectionConfirmId === ""}
              onClick={() => deleteInspection.mutate(deleteInspectionConfirmId)}
            >
              <Trash2 className="mr-1 size-3.5" />
              {deleteInspection.isPending ? "Deleting…" : "Delete inspection record"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
