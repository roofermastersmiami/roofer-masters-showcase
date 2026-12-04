import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Bell,
  CalendarPlus,
  ClipboardList,
  Download,
  FileText,
  Plus,
  RefreshCw,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { assemblePermitPacketPdf } from "@/lib/permit-packet";
import { buildPermitPortalPayload } from "@/lib/permit-portal-payload";
import type { RoofDrawing } from "@/lib/roof-geometry";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  createPermitApplication,
  createPermitInspection,
  getPermitWorkspace,
  updatePermitApplication,
  updatePermitInspection,
  recordPermitRejection,
  recordPermitDocumentUpload,
  markPermitNotificationRead,
  createRoofProductApproval,
  verifyRoofProductApproval,
  savePermitNocTracking,
  saveCompanyPermitSettings,
} from "@/lib/permitting.functions";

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

export function PermitRecords() {
  const queryClient = useQueryClient();
  const workspace = useQuery({
    queryKey: ["permit-workspace"],
    queryFn: () => getPermitWorkspace(),
  });
  const [jobId, setJobId] = useState("");
  const [jurisdiction, setJurisdiction] = useState("Miami-Dade County — unincorporated area");
  const [jurisdictionProfileId, setJurisdictionProfileId] = useState(
    MIAMI_DADE_UNINCORPORATED_PROFILE.id,
  );
  const [propertyFolio, setPropertyFolio] = useState("");
  const [parcelAuthorityVerified, setParcelAuthorityVerified] = useState(false);
  const [roofingSystem, setRoofingSystem] = useState<RoofingSystem>("metal");
  const [projectKind, setProjectKind] = useState<PermitProjectKind>("reroof");
  const [permitType, setPermitType] = useState("Roof replacement");
  const [portalUrl, setPortalUrl] = useState("");
  const [permitFee, setPermitFee] = useState("");
  const [applicationNotes, setApplicationNotes] = useState("");
  const [applicationId, setApplicationId] = useState("");
  const [inspectionType, setInspectionType] = useState("Roof dry-in");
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
  const [qualifierSettings, setQualifierSettings] = useState({
    company_name: "",
    qualifier_name: "",
    ccc_license_number: "",
    qualifier_phone: "",
    qualifier_email: "",
  });
  const [qualifierSettingsTouched, setQualifierSettingsTouched] = useState<Record<string, boolean>>(
    {},
  );

  const refresh = async () => queryClient.invalidateQueries({ queryKey: ["permit-workspace"] });
  const saveQualifierSettings = useMutation({
    mutationFn: () =>
      saveCompanyPermitSettings({
        data: {
          company_name: qualifierSettingsTouched["company_name"]
            ? qualifierSettings.company_name
            : workspace.data?.permitSettings?.company_name || "Roofer Masters",
          qualifier_name: qualifierSettingsTouched["qualifier_name"]
            ? qualifierSettings.qualifier_name
            : workspace.data?.permitSettings?.qualifier_name || "",
          ccc_license_number: qualifierSettingsTouched["ccc_license_number"]
            ? qualifierSettings.ccc_license_number
            : workspace.data?.permitSettings?.ccc_license_number || "",
          qualifier_phone: qualifierSettingsTouched["qualifier_phone"]
            ? qualifierSettings.qualifier_phone
            : workspace.data?.permitSettings?.qualifier_phone || "",
          qualifier_email: qualifierSettingsTouched["qualifier_email"]
            ? qualifierSettings.qualifier_email
            : workspace.data?.permitSettings?.qualifier_email || "",
        },
      }),
    onSuccess: async () => {
      setQualifierSettingsTouched({});
      setQualifierSettings({
        company_name: "",
        qualifier_name: "",
        ccc_license_number: "",
        qualifier_phone: "",
        qualifier_email: "",
      });
      toast.success("Company permit qualifier settings saved.");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save company permit settings."),
  });
  const markNotificationRead = useMutation({
    mutationFn: (id: string) => markPermitNotificationRead({ data: { id } }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message || "Could not mark notification as read."),
  });
  const createApplication = useMutation({
    mutationFn: () =>
      createPermitApplication({
        data: {
          roof_job_id: jobId,
          jurisdiction_name: jurisdiction,
          jurisdiction_code: jurisdictionProfileId,
          permit_type: permitType,
          application_status: "draft",
          portal_url: portalUrl.trim() || null,
          fee_cents: permitFee.trim() ? Math.round(Number(permitFee) * 100) : null,
          notes: [
            `Project type: ${projectKind}`,
            `Roofing system: ${roofingSystem}`,
            propertyFolio.trim() ? `Property folio: ${propertyFolio.trim()}` : "",
            parcelAuthorityVerified
              ? jurisdictionProfileId === MIAMI_DADE_UNINCORPORATED_PROFILE.id
                ? "User confirmed the folio and unincorporated Miami-Dade parcel authority against property records."
                : `User attested that the property is within ${jurisdiction}. Verify against official parcel records; this is not municipal approval.`
              : "",
            applicationNotes.trim(),
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      }),
    onSuccess: async () => {
      toast.success("Permit application draft saved.");
      setPortalUrl("");
      setPermitFee("");
      setApplicationNotes("");
      setParcelAuthorityVerified(false);
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save permit application."),
  });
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
        "Product approval reference saved as unverified. Check the issuing authority before marking it verified.",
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
        "Notice of Commencement tracking saved. Requirement remains a staff-confirmed determination.",
      );
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save NOC tracking."),
  });
  const createInspection = useMutation({
    mutationFn: () =>
      createPermitInspection({
        data: {
          application_id: applicationId,
          inspection_type: inspectionType,
          scheduling_status: "requested",
          notes: inspectionNotes,
        },
      }),
    onSuccess: async () => {
      toast.success("Inspection request recorded. It is not marked municipality-confirmed.");
      setInspectionNotes("");
      await refresh();
    },
    onError: (error) => toast.error(error.message || "Could not save inspection."),
  });
  const notifications = workspace.data?.notifications ?? [];
  const applications = workspace.data?.applications ?? [];
  const inspections = workspace.data?.inspections ?? [];
  const approvals = workspace.data?.approvals ?? [];
  const nocTracking = workspace.data?.nocTracking ?? [];
  const jobs = workspace.data?.jobs ?? [];
  const jurisdictionChecklist = getPermitChecklist({
    profileId: jurisdictionProfileId,
    roofingSystem,
    projectKind,
    folio: propertyFolio,
    parcelAuthorityVerified: parcelAuthorityVerified,
  });

  const markReady = useMutation({
    mutationFn: (id: string) =>
      updatePermitApplication({ data: { id, changes: { application_status: "ready_to_submit" } } }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message || "Could not update application."),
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
      toast.success("Submission recorded. Confirm this was submitted externally.");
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
      const job = jobs.find((candidate) => candidate.id === application.roof_job_id);
      const savedDetails = parseSavedPermitDetails(application.notes);
      const drawingsForJobProperty =
        workspace.data?.roofDrawings?.filter(
          (drawing) => drawing.property_id === job?.property_id,
        ) ?? [];
      const linkedRoofDrawing = job?.drawing_id
        ? drawingsForJobProperty.find((drawing) => drawing.id === job.drawing_id)
        : undefined;
      const selectedRoofDrawing = linkedRoofDrawing ?? drawingsForJobProperty[0];
      const roofDrawing = selectedRoofDrawing?.geometry as unknown as RoofDrawing | null;
      let jurisdictionChecklist: PermitChecklistResult | null = null;
      if (application.jurisdiction_code) {
        try {
          jurisdictionChecklist = getPermitChecklist({
            profileId: application.jurisdiction_code,
            ...(savedDetails.roofingSystem ? { roofingSystem: savedDetails.roofingSystem } : {}),
            ...(savedDetails.projectKind ? { projectKind: savedDetails.projectKind } : {}),
            folio: savedDetails.propertyFolio,
            parcelAuthorityVerified: savedDetails.parcelAuthorityVerified,
          });
        } catch {
          jurisdictionChecklist = null;
        }
      }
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
      const productApprovalsForApplication = approvals
        .filter((item) => item.permit_application_id === application.id)
        .map((item) => ({
          kind: item.approval_kind,
          number: item.approval_number,
          manufacturer: item.manufacturer,
          productName: item.product_name,
        }));
      const noc = nocTracking.find((item) => item.permit_application_id === application.id);
      const portalPreparation = buildPermitPortalPayload({
        jurisdiction: application.jurisdiction_name,
        profileId: application.jurisdiction_code ?? null,
        portalUrl: application.portal_url ?? "",
        permitType: application.permit_type,
        propertyAddress: job?.address ?? "",
        propertyFolio: savedDetails.propertyFolio,
        projectKind: savedDetails.projectKind,
        roofingSystem: savedDetails.roofingSystem,
        applicationNotes: application.notes ?? "",
        permitFeeCents: application.fee_cents,
        companyName: workspace.data?.permitSettings?.company_name ?? null,
        qualifier: workspace.data?.permitSettings ?? null,
        productApprovals: productApprovalsForApplication,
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
        checklist: jurisdictionChecklist,
      });
      const mergedBytes = await assemblePermitPacketPdf(
        {
          company: {
            companyName: workspace.data?.permitSettings?.company_name,
            qualifierName: workspace.data?.permitSettings?.qualifier_name,
            cccLicenseNumber: workspace.data?.permitSettings?.ccc_license_number,
            phone: workspace.data?.permitSettings?.qualifier_phone,
            email: workspace.data?.permitSettings?.qualifier_email,
          },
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
      toast.success("Merged permit packet generated with uploaded source documents.");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not generate permit summary.");
      return false;
    }
  };

  const submitAndOpenPortal = async (application: (typeof applications)[number]) => {
    const portalUrl = application.portal_url?.trim();
    if (!portalUrl) {
      toast.error("Add the official jurisdiction portal URL before continuing.");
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
      const job = jobs.find((candidate) => candidate.id === application.roof_job_id);
      const savedDetails = parseSavedPermitDetails(application.notes);
      const drawingsForJobProperty =
        workspace.data?.roofDrawings?.filter(
          (drawing) => drawing.property_id === job?.property_id,
        ) ?? [];
      const linkedRoofDrawing = job?.drawing_id
        ? drawingsForJobProperty.find((drawing) => drawing.id === job.drawing_id)
        : undefined;
      const selectedRoofDrawing =
        linkedRoofDrawing ??
        (drawingsForJobProperty.length === 1 ? drawingsForJobProperty[0] : undefined);
      const roofDrawing = selectedRoofDrawing?.geometry as unknown as RoofDrawing | null;
      let jurisdictionChecklist: PermitChecklistResult | null = null;
      if (application.jurisdiction_code) {
        try {
          jurisdictionChecklist = getPermitChecklist({
            profileId: application.jurisdiction_code,
            ...(savedDetails.roofingSystem ? { roofingSystem: savedDetails.roofingSystem } : {}),
            ...(savedDetails.projectKind ? { projectKind: savedDetails.projectKind } : {}),
            folio: savedDetails.propertyFolio,
            parcelAuthorityVerified: savedDetails.parcelAuthorityVerified,
          });
        } catch {
          jurisdictionChecklist = null;
        }
      }
      const noc = nocTracking.find((item) => item.permit_application_id === application.id);
      const payload = buildPermitPortalPayload({
        jurisdiction: application.jurisdiction_name,
        profileId: application.jurisdiction_code ?? null,
        portalUrl: parsed.toString(),
        permitType: application.permit_type,
        propertyAddress: job?.address ?? "",
        propertyFolio: savedDetails.propertyFolio,
        projectKind: savedDetails.projectKind,
        roofingSystem: savedDetails.roofingSystem,
        applicationNotes: application.notes ?? "",
        permitFeeCents: application.fee_cents,
        companyName: workspace.data?.permitSettings?.company_name ?? null,
        qualifier: workspace.data?.permitSettings ?? null,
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
        checklist: jurisdictionChecklist,
      });
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      portalTab.location.replace(parsed.toString());
      toast.success(
        "Permit packet download started; portal autofill payload copied. Review and submit it in the municipality portal.",
      );
    } catch (error) {
      portalTab.close();
      toast.error(error instanceof Error ? error.message : "Could not prepare portal handoff.");
    }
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
            Company-owned records linked to existing roof jobs.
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
                Company name, contractor contact, qualifier, and CCC license details are included in
                generated permit documents. Verify all details before filing.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              {(
                [
                  ["company_name", "Company name"],
                  ["qualifier_name", "Qualifier name"],
                  ["ccc_license_number", "Florida CCC license number"],
                  ["qualifier_phone", "Company phone"],
                  ["qualifier_email", "Company email"],
                ] as const
              ).map(([field, label]) => (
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
                      setQualifierSettingsTouched((current) => ({ ...current, [field]: true }));
                    }}
                    maxLength={
                      field === "company_name" || field === "qualifier_name"
                        ? 160
                        : field === "ccc_license_number"
                          ? 64
                          : field === "qualifier_phone"
                            ? 40
                            : 254
                    }
                  />
                </label>
              ))}
              <div className="sm:col-span-2">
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
                  Start a draft linked to a roofing job. Submission is always recorded manually
                  after external confirmation.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  className="space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    createApplication.mutate();
                  }}
                >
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
                      }}
                      required
                    >
                      <option value="">Choose a job…</option>
                      {jobs.map((job) => (
                        <option key={job.id} value={job.id}>
                          {job.title}
                          {job.address ? ` — ${job.address}` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass} htmlFor="permit-profile">
                        Permit authority / checklist
                      </label>
                      <select
                        id="permit-profile"
                        className={inputClass}
                        value={jurisdictionProfileId}
                        onChange={(event) => {
                          const profileId = event.target.value;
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
                      <Input
                        id="permit-type"
                        value={permitType}
                        onChange={(event) => setPermitType(event.target.value)}
                        maxLength={120}
                        required
                      />
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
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
                      <label className={labelClass} htmlFor="permit-roof-system">
                        Roof system
                      </label>
                      <select
                        id="permit-roof-system"
                        className={inputClass}
                        value={roofingSystem}
                        onChange={(event) => setRoofingSystem(event.target.value as RoofingSystem)}
                      >
                        <option value="low_slope">Low slope / flat</option>
                        <option value="asphalt_shingle">Asphalt shingles</option>
                        <option value="tile">Concrete / clay tile</option>
                        <option value="metal">Metal roof</option>
                        <option value="wood_shake">Wood shingles / shakes</option>
                        <option value="other">Other / mixed</option>
                      </select>
                    </div>
                    {jurisdictionProfileId === MIAMI_DADE_UNINCORPORATED_PROFILE.id && (
                      <div>
                        <label className={labelClass} htmlFor="permit-folio">
                          Property folio
                        </label>
                        <Input
                          id="permit-folio"
                          value={propertyFolio}
                          onChange={(event) => setPropertyFolio(event.target.value)}
                          placeholder="Required to confirm County jurisdiction"
                          maxLength={40}
                        />
                        <FolioLookup
                          address={jobs.find((job) => job.id === jobId)?.address ?? ""}
                          onUse={(folio) => {
                            setPropertyFolio(folio);
                            // A looked-up folio is a suggestion: the confirmation must be given again.
                            setParcelAuthorityVerified(false);
                          }}
                        />
                      </div>
                    )}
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
                      <span>
                        {jurisdictionProfileId === MIAMI_DADE_UNINCORPORATED_PROFILE.id
                          ? "I checked the property record, confirmed the folio begins with 30, and verified this address is in unincorporated Miami-Dade. This is an internal intake confirmation, not County approval."
                          : `I verified this property address is within ${jurisdiction} limits and checked the current requirements with its Building Division. This is an internal intake confirmation, not municipal approval.`}
                      </span>
                    </label>
                  )}
                  <div>
                    <label className={labelClass} htmlFor="permit-jurisdiction">
                      Jurisdiction name
                    </label>
                    <Input
                      id="permit-jurisdiction"
                      value={jurisdiction}
                      onChange={(event) => setJurisdiction(event.target.value)}
                      maxLength={160}
                      required
                    />
                  </div>
                  <Card className="border-dashed">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">Source-backed preparation checklist</CardTitle>
                      <CardDescription>
                        {jurisdictionChecklist.profile.authorityScope} Code reference:{" "}
                        {jurisdictionChecklist.profile.codeEdition}, referenced through{" "}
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
                          ? "Checklist scope matches the selected inputs; verify the parcel authority before filing."
                          : "Authority / project scope is not confirmed. Do not treat this checklist as filing-ready."}
                      </p>
                      {jurisdictionChecklist.warnings.map((warning) => (
                        <p key={warning} className="text-amber-700 dark:text-amber-400">
                          {warning}
                        </p>
                      ))}
                      <p className="text-muted-foreground">
                        Reference links:{" "}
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
                          No generic checklist is loaded for this selection. Confirm the exact local
                          authority and current permit packet before filing.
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
                  <div className="grid gap-3 sm:grid-cols-2">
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
                  <div>
                    <label className={labelClass} htmlFor="permit-portal">
                      Official portal link (optional)
                    </label>
                    <Input
                      id="permit-portal"
                      type="url"
                      placeholder="https://"
                      value={portalUrl}
                      onChange={(event) => setPortalUrl(event.target.value)}
                    />
                  </div>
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
                      !jobId ||
                      !jurisdiction.trim() ||
                      !permitType.trim() ||
                      (permitFee.trim() !== "" &&
                        (!Number.isFinite(Number(permitFee)) || Number(permitFee) < 0)) ||
                      createApplication.isPending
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
                  Requests are not treated as confirmed appointments until you update them with the
                  official details.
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
                    <Input
                      id="inspection-type"
                      value={inspectionType}
                      onChange={(event) => setInspectionType(event.target.value)}
                      maxLength={120}
                      required
                    />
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
                      !applicationId || !inspectionType.trim() || createInspection.isPending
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
                        return (
                          <tr key={item.id} className="border-b last:border-0">
                            <td className="py-3 pr-3">
                              <div className="font-medium">{job?.title ?? "Roofing job"}</div>
                              <div className="text-xs text-muted-foreground">
                                {job?.address ?? ""}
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
                                  {String(item.application_status).replaceAll("_", " ")}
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
                                  disabled={!item.portal_url}
                                >
                                  Submit &amp; Open Portal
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
                                    <FileText className="mr-1 size-3.5" /> Load documents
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
                                        Open the authority documents, complete the applicable forms,
                                        then upload the signed PDFs or scans here. The CRM does not
                                        submit or auto-sign official forms.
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
                                  disabled={markReady.isPending}
                                  onClick={() => markReady.mutate(item.id)}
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
                Track the exact approval evidence attached to each permit. An approval number alone
                does not prove the proposed assembly, design pressure, or installation is covered.
                Official searches:{" "}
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
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Verification is an internal staff record. Confirm the live approval status, HVHZ
                applicability, code edition, approved assembly, design-pressure limits, and
                installation details against the official NOA / FPA before submission. A
                code-edition label is not a compatibility determination. Store the supporting PDF in
                the permit application's private document folder.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Notice of Commencement (NOC) tracking</CardTitle>
              <CardDescription>
                Record the applicable authority's current threshold and the Clerk's recording
                evidence. The CRM does not decide whether an NOC is legally required.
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
                    onChange={(event) => setNocApplicationId(event.target.value)}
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
                    placeholder="Record the exact source and applicability; do not rely on a generic threshold."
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
                Thresholds and exemption rules vary by jurisdiction, project type, and current law.
                Record the official source and assessment basis. Mark “Recorded by Clerk” only after
                receiving the official recording evidence.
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
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">
            Important: “Record submitted,” “Mark scheduled,” and inspection outcomes are manual CRM
            updates. They do not contact a municipal portal or independently verify municipal
            status. Add the official permit number, confirmation number, and documents after
            receiving them.
          </p>
        </>
      )}
    </div>
  );
}
