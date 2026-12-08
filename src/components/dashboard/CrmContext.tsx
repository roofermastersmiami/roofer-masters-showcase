import { createContext, useContext } from "react";
import type { Lead } from "./data";
import { uiText, type UiLanguage, type UiStringKey } from "@/lib/ui-language";
export type CrmState = {
  leads: Lead[];
  /** Interface language (WS5): the shell owns the per-user preference
   * (migration 0112); sections read it — and the translator — here. */
  language: UiLanguage;
  t: (key: UiStringKey) => string;
  onOpen: (lead: Lead) => void;
  openProposals: (leadId?: string) => void;
  proposalLeadId: string | null;
  clearProposalLead: () => void;
  go: (section: string) => void;
  roofReportRequest: { propertyId: string; customerId: string; address: string } | null;
  clearRoofReportRequest: () => void;
  selectedRoofReportId: string | null;
  openRoofMeasurements: (reportId: string | null) => void;
  /** A PDF handed to PDF Studio by another CRM section (roof report, proposal). */
  pdfStudioRequest: { doc: { name: string; bytes: Uint8Array } | null } | null;
  openPdfStudio: (doc: { name: string; bytes: Uint8Array } | null) => void;
  clearPdfStudioRequest: () => void;
};
export const CrmContext = createContext<CrmState | null>(null);
export function useCrm() {
  const value = useContext(CrmContext);
  if (!value) throw new Error("CRM workspace missing");
  return value;
}

const ENGLISH_FALLBACK: { language: UiLanguage; t: (key: UiStringKey) => string } = {
  language: "en",
  t: (key) => uiText("en", key),
};

/**
 * The interface language + translator for chrome components. Unlike
 * useCrm this never throws: a component rendered outside the shell
 * (an isolated test, a standalone preview) falls back to English —
 * the same rule as a user with no saved preference (WS5).
 */
export function useUiLanguage(): { language: UiLanguage; t: (key: UiStringKey) => string } {
  const value = useContext(CrmContext);
  return value ? { language: value.language, t: value.t } : ENGLISH_FALLBACK;
}
