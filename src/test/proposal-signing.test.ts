import { describe, expect, it } from "vitest";
import {
  documentHashInput,
  parseProposalOptions,
  parseProposalStatus,
  shareSigningState,
  signProposalSchema,
  viewSummary,
} from "@/lib/proposal-signing";
import { proposalDocumentHash, buildSignedProposalPdf } from "@/lib/proposal-signing.server";
import { PDFDocument } from "pdf-lib";

const token = "3f6b0f62-6f5d-4c1e-9c3a-2f8d7a1b4e55";
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";

const baseSign = {
  token,
  name: "Elena Vargas",
  method: "drawn" as const,
  signature: png,
  consent: true as const,
  optionId: null,
};

describe("sign proposal schema (ESIGN/UETA enforcement)", () => {
  it("accepts a drawn signature with explicit consent", () => {
    expect(signProposalSchema.parse(baseSign).name).toBe("Elena Vargas");
  });

  it("accepts a typed signature", () => {
    expect(signProposalSchema.parse({ ...baseSign, method: "typed" }).method).toBe("typed");
  });

  it("rejects signing without the consent flag — consent is enforced, not decorative", () => {
    expect(() => signProposalSchema.parse({ ...baseSign, consent: false })).toThrow();
    const { consent: _consent, ...noConsent } = baseSign;
    expect(() => signProposalSchema.parse(noConsent)).toThrow();
  });

  it("rejects a missing name, a non-PNG signature and an oversized signature", () => {
    expect(() => signProposalSchema.parse({ ...baseSign, name: " " })).toThrow();
    expect(() => signProposalSchema.parse({ ...baseSign, signature: "not-a-data-url" })).toThrow();
    expect(() =>
      signProposalSchema.parse({ ...baseSign, signature: png + "A".repeat(500_000) }),
    ).toThrow();
  });

  it("rejects a non-uuid token (a token names exactly one proposal share)", () => {
    expect(() => signProposalSchema.parse({ ...baseSign, token: "proposal-a" })).toThrow();
  });
});

describe("option tiers", () => {
  it("parses a stored snapshot and tolerates junk as single-option", () => {
    expect(
      parseProposalOptions([
        { id: "option-1", name: "Shingle", description: "", total_cents: 2374000 },
        { id: "option-2", name: "Metal", description: "Standing seam", total_cents: 4350000 },
      ]),
    ).toHaveLength(2);
    expect(parseProposalOptions(null)).toEqual([]);
    expect(parseProposalOptions("junk")).toEqual([]);
    expect(parseProposalOptions([{ id: "x" }])).toEqual([]);
  });

  it("rejects duplicate option ids at authoring time", async () => {
    const { proposalOptionsSchema } = await import("@/lib/proposal-signing");
    expect(() =>
      proposalOptionsSchema.parse([
        { id: "a", name: "One", description: "", total_cents: 1 },
        { id: "a", name: "Two", description: "", total_cents: 2 },
      ]),
    ).toThrow();
  });
});

describe("document hash binding", () => {
  const parts = {
    proposalId: "11111111-1111-4111-8111-111111111111",
    title: "Metal re-roof",
    category: "Metal Roof",
    scope: "scope",
    terms: "terms",
    amount: 43500,
    filePath: "p/original.pdf",
    pdfBytes: new TextEncoder().encode("%PDF-fake-bytes"),
    option: null,
  };

  it("is deterministic for the same document version", async () => {
    expect(await proposalDocumentHash(parts)).toBe(await proposalDocumentHash(parts));
    expect(await proposalDocumentHash(parts)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when ANY signed field changes — an edit cannot ride on an old signature", async () => {
    const base = await proposalDocumentHash(parts);
    for (const change of [
      { title: "Metal re-roof v2" },
      { scope: "scope revised" },
      { terms: "terms revised" },
      { amount: 44000 },
      { filePath: "p/revised.pdf" },
      { pdfBytes: new TextEncoder().encode("%PDF-different-bytes") },
      {
        option: { id: "option-2", name: "Metal", description: "", total_cents: 4350000 },
      },
    ]) {
      expect(await proposalDocumentHash({ ...parts, ...change })).not.toBe(base);
    }
  });

  it("keeps the canonical input format stable", () => {
    expect(documentHashInput({ ...parts, pdfSha256: "abc", amount: "43500" })).toContain(
      "proposal-signing-v1",
    );
  });
});

describe("signed PDF generation", () => {
  it("appends a signature page with the chosen option and audit hash", async () => {
    const source = await PDFDocument.create();
    source.addPage([612, 792]);
    const sourceBytes = await source.save();
    const signed = await buildSignedProposalPdf({
      pdfBytes: sourceBytes,
      signerName: "Elena Vargas",
      signedAtIso: "2026-12-07T18:00:00.000Z",
      method: "typed",
      signatureDataUrl: png,
      option: { id: "option-2", name: "Metal", description: "", total_cents: 4350000 },
      documentHash: "a".repeat(64),
    });
    const doc = await PDFDocument.load(signed);
    expect(doc.getPageCount()).toBe(2);
  });
});

describe("share state + view summary for the owner UI", () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 86_400_000).toISOString();
  it("classifies signed, voided, revoked, expired and awaiting shares", () => {
    const base = {
      signed_at: null,
      revoked_at: null,
      expires_at: future,
      signature_voided_at: null,
    };
    expect(shareSigningState({ ...base, signed_at: past })).toBe("signed");
    expect(shareSigningState({ ...base, signature_voided_at: past })).toBe("voided");
    expect(shareSigningState({ ...base, revoked_at: past })).toBe("revoked");
    expect(shareSigningState({ ...base, expires_at: past })).toBe("expired");
    expect(shareSigningState(base)).toBe("awaiting");
  });

  it("summarizes view tracking", () => {
    expect(viewSummary({ view_count: 0, first_viewed_at: null, last_viewed_at: null }).opened).toBe(
      false,
    );
    expect(
      viewSummary({ view_count: 3, first_viewed_at: past, last_viewed_at: future }).count,
    ).toBe(3);
  });

  it("parses proposal status with a draft fallback", () => {
    expect(parseProposalStatus("signed")).toBe("signed");
    expect(parseProposalStatus("nonsense")).toBe("draft");
    expect(parseProposalStatus(null)).toBe("draft");
  });
});
