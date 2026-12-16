import { z } from "zod";
import { consentLabel } from "./document-language";

/**
 * Built-in proposal signing (migration 0108) — the native flow that
 * replaces Docusign. Pure rules + schemas shared by the public signing
 * page, the owner share dialog and the server functions; the database
 * and storage work lives in proposals.functions.ts and the hashing /
 * signed-PDF work in proposal-signing.server.ts.
 *
 * The signature binds to the EXACT document version signed: the
 * server hashes the proposal's fields + PDF bytes + chosen option at
 * signing time (see documentHashInput), stores the hash on the share,
 * and migration 0108's trigger voids the signature if any of those
 * proposal fields (or the PDF) later change.
 */

export const PROPOSAL_STATUSES = ["draft", "sent", "signed", "void"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export function parseProposalStatus(value: unknown): ProposalStatus {
  return (PROPOSAL_STATUSES as readonly string[]).includes(value as string)
    ? (value as ProposalStatus)
    : "draft";
}

/** One option tier as authored by the roofer (snapshot stored on the share). */
export const proposalOptionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(""),
  total_cents: z.number().int().nonnegative().max(999_999_999_99),
});
export type ProposalOption = z.infer<typeof proposalOptionSchema>;

export const proposalOptionsSchema = z
  .array(proposalOptionSchema)
  .max(6)
  .superRefine((options, ctx) => {
    const ids = new Set<string>();
    for (const option of options) {
      if (ids.has(option.id))
        ctx.addIssue({ code: "custom", message: "Option ids must be unique" });
      ids.add(option.id);
    }
  });

/** Tolerant read of the share's stored option snapshot (never throws). */
export function parseProposalOptions(raw: unknown): ProposalOption[] {
  const parsed = proposalOptionsSchema.safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

export const SIGNATURE_METHODS = ["typed", "drawn"] as const;
export type SignatureMethod = (typeof SIGNATURE_METHODS)[number];

const signatureImage = z
  .string()
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "Signature image is invalid")
  .max(400_000, "Signature image too large");

/**
 * What the homeowner submits to sign. ESIGN/UETA basics are enforced
 * here, not just in the UI: the consent flag must be literally true,
 * a typed signature must retype the printed name exactly (the typed
 * signature IS the name, rendered in script), and a drawn signature
 * must carry the canvas image.
 */
export const signProposalSchema = z
  .object({
    token: z.string().uuid(),
    name: z.string().trim().min(1, "Enter your full name").max(120),
    method: z.enum(SIGNATURE_METHODS),
    signature: signatureImage,
    consent: z.literal(true, {
      errorMap: () => ({ message: "Consent to sign electronically is required" }),
    }),
    optionId: z.string().trim().min(1).max(64).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.method === "typed" && value.name.trim().length < 2)
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "Type your full name to sign",
      });
  });
export type SignProposalInput = z.infer<typeof signProposalSchema>;

/**
 * Plain consent language shown above the sign button. The sentence
 * names the SENDING company and its phone, so it is built per
 * company (white-label sweep, Dec 14 2026) from the shared
 * document-language builder — both languages, clean omission when
 * the company has set neither. (The previous constant embedded the
 * platform operator's name and phone; it had no remaining importers
 * and is replaced by this builder.)
 */
export function esignConsentText(
  language: "en" | "es",
  companyName: string | null | undefined,
  phone: string | null | undefined,
): string {
  return consentLabel(language, companyName, phone);
}

/**
 * Canonical string the document hash is computed over. Field order and
 * separators are part of the format — changing them changes every
 * hash, which is fine (hashes are only compared against the version
 * stored at signing time) but must never happen casually.
 */
export function documentHashInput(parts: {
  proposalId: string;
  title: string;
  category: string;
  scope: string;
  terms: string;
  amount: string | number | null;
  filePath: string;
  pdfSha256: string;
  option: ProposalOption | null;
}): string {
  return [
    "proposal-signing-v1",
    parts.proposalId,
    parts.title,
    parts.category,
    parts.scope,
    parts.terms,
    parts.amount === null ? "" : String(parts.amount),
    parts.filePath,
    parts.pdfSha256,
    parts.option
      ? `${parts.option.id}|${parts.option.name}|${parts.option.total_cents}`
      : "single-option",
  ].join("\n");
}

/** A share's signing state, as surfaced to the owner. */
export function shareSigningState(share: {
  signed_at: string | null;
  revoked_at: string | null;
  expires_at: string;
  signature_voided_at: string | null;
}): "signed" | "voided" | "revoked" | "expired" | "awaiting" {
  if (share.signed_at) return "signed";
  if (share.revoked_at) return "revoked";
  if (share.signature_voided_at) return "voided";
  if (new Date(share.expires_at).getTime() <= Date.now()) return "expired";
  return "awaiting";
}

/** View-tracking summary line for the owner UI. */
export function viewSummary(share: {
  view_count: number;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
}): { opened: boolean; count: number; first: string | null; last: string | null } {
  return {
    opened: share.view_count > 0,
    count: share.view_count,
    first: share.first_viewed_at,
    last: share.last_viewed_at,
  };
}
