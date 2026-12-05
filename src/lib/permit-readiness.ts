/**
 * Pure missing-information check for a permit application, shared by the
 * Permitting UI (readiness panel, packet banner) and tests.
 *
 * It reports what is missing; it never invents values. "Required" items are
 * the fields the permit packet and portal handoff need in order to describe
 * the job truthfully. The CCC license number is required because a Florida
 * roofing permit application names the licensee of record — while it is
 * empty the packet must show it as missing rather than imply licensure.
 */
export interface PermitReadinessApplication {
  jurisdiction_name?: string | null;
  jurisdiction_id?: string | null;
  permit_type?: string | null;
  roof_system?: string | null;
  assembly_id?: string | null;
  underlayment?: string | null;
  attachment_method?: string | null;
  folio_number?: string | null;
  legal_description?: string | null;
  owner_name?: string | null;
  contract_value_cents?: number | null;
  portal_url?: string | null;
}

export interface PermitReadinessSettings {
  company_name?: string | null;
  company_legal_name?: string | null;
  company_address_line?: string | null;
  company_city?: string | null;
  company_state?: string | null;
  company_zip?: string | null;
  qualifier_name?: string | null;
  ccc_license_number?: string | null;
}

export interface PermitReadinessNoc {
  assessed: boolean;
  required: boolean;
  recorded: boolean;
}

export interface PermitReadinessDocuments {
  /** True once the documents package (NOC + nailing affidavit) was generated. */
  packageGenerated: boolean;
  nocStatus: "not_started" | "prepared" | "signed" | "notarized" | "recorded";
  affidavitStatus: "not_prepared" | "prepared" | "signed" | "notarized" | "filed";
}

export interface PermitReadinessInput {
  application: PermitReadinessApplication;
  settings: PermitReadinessSettings;
  hasDrawing: boolean;
  approvalCount: number;
  verifiedApprovalCount: number;
  noc: PermitReadinessNoc | null;
  /** Optional: the signable papers' state, when the caller tracks it. */
  documents?: PermitReadinessDocuments;
}

export interface PermitMissingItem {
  key: string;
  label: string;
  severity: "required" | "recommended";
}

function blank(value: string | null | undefined): boolean {
  return !value || !value.trim();
}

export function getPermitReadiness(input: PermitReadinessInput): PermitMissingItem[] {
  const { application, settings } = input;
  const missing: PermitMissingItem[] = [];
  const required = (key: string, label: string) =>
    missing.push({ key, label, severity: "required" });
  const recommended = (key: string, label: string) =>
    missing.push({ key, label, severity: "recommended" });

  if (blank(application.jurisdiction_name) && !application.jurisdiction_id)
    required("jurisdiction", "Jurisdiction");
  if (blank(application.permit_type)) required("permit_type", "Permit type");
  if (blank(application.roof_system)) required("roof_system", "Roofing system");
  // The named roof assembly (material stack) is what ties the permit to
  // the proposal and the material order; recommended, not required — a
  // jurisdiction never asks for our internal stack name.
  if (blank(application.assembly_id)) recommended("assembly", "Roof assembly (material stack)");
  if (blank(application.underlayment)) required("underlayment", "Underlayment");
  if (blank(application.attachment_method)) required("attachment_method", "Attachment method");
  if (blank(application.folio_number)) required("folio_number", "Property folio number");
  if (blank(application.legal_description)) required("legal_description", "Legal description");
  if (blank(application.owner_name)) required("owner_name", "Property owner name");
  if (application.contract_value_cents == null) required("contract_value", "Contract value");
  if (!input.hasDrawing) required("drawing", "Measured roof drawing linked to the job's property");
  if (input.approvalCount === 0)
    required("approvals", "At least one product approval / NOA reference");

  if (blank(settings.company_legal_name) && blank(settings.company_name))
    required("company_name", "Company name (permit settings)");
  if (
    blank(settings.company_address_line) ||
    blank(settings.company_city) ||
    blank(settings.company_zip)
  )
    required("company_address", "Company address (permit settings)");
  if (blank(settings.qualifier_name))
    required("qualifier_name", "Qualifier name (permit settings)");
  if (blank(settings.ccc_license_number))
    required("ccc_license_number", "CCC license number (qualifier of record, permit settings)");

  if (blank(application.portal_url))
    recommended("portal_url", "Official portal URL for the handoff");
  if (input.approvalCount > 0 && input.verifiedApprovalCount === 0)
    recommended("approvals_verified", "Verify at least one product approval against its source");
  if (!input.noc || !input.noc.assessed)
    recommended("noc_assessment", "Notice of Commencement assessment");
  if (input.noc?.required && !input.noc.recorded)
    required(
      "noc_recorded",
      "Recorded Notice of Commencement (required before the first inspection)",
    );

  if (input.documents) {
    const documents = input.documents;
    if (!documents.packageGenerated)
      recommended(
        "documents_package",
        "Documents package not generated yet (Notice of Commencement + nailing affidavit)",
      );
    if (documents.affidavitStatus === "not_prepared")
      recommended("affidavit_prepared", "Roof deck nailing affidavit not prepared yet");
    else if (documents.affidavitStatus === "prepared")
      recommended(
        "affidavit_signed",
        "Nailing affidavit prepared — still needs the qualifier's signature and a notary",
      );
    else if (documents.affidavitStatus === "signed")
      recommended("affidavit_notarized", "Nailing affidavit signed — still needs notarization");
    if (documents.nocStatus === "prepared")
      recommended(
        "noc_signed",
        "Notice of Commencement prepared — still needs the owner's signature and a notary",
      );
    else if (documents.nocStatus === "signed")
      recommended("noc_notarized", "Notice of Commencement signed — still needs notarization");
  }

  return missing;
}

export function getPacketMissingInfo(input: PermitReadinessInput): PermitMissingItem[] {
  return getPermitReadiness(input).filter((item) => item.severity === "required");
}
