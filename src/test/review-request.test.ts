import { describe, expect, it } from "vitest";
import {
  buildReviewRequestMessage,
  greetingName,
  isUsableReviewUrl,
  plainWorkDescription,
  reviewCopyIsClean,
  reviewMailtoHref,
  reviewRequestActivityBody,
  reviewRequestDue,
  reviewRequestState,
  reviewSmsHref,
  reviewWhatsAppHref,
  REVIEW_REQUEST_BANNED_PATTERNS,
} from "@/lib/review-request";

const LINK = "https://g.page/r/CdExample123/review";

describe("review request trigger", () => {
  it("is due only when a job is completed and not yet asked", () => {
    expect(reviewRequestDue({ status: "completed", review_requested_at: null })).toBe(true);
    expect(reviewRequestDue({ status: "completed" })).toBe(true);
    for (const status of ["scheduled", "in_progress", "on_hold"]) {
      expect(reviewRequestDue({ status, review_requested_at: null })).toBe(false);
    }
    expect(
      reviewRequestDue({ status: "completed", review_requested_at: "2026-12-06T15:00:00Z" }),
    ).toBe(false);
    // A stamp on a not-completed job (should not happen) never makes it due.
    expect(
      reviewRequestDue({ status: "in_progress", review_requested_at: "2026-12-06T15:00:00Z" }),
    ).toBe(false);
  });

  it("walks the states in order: not completed → needs link → ready → sent", () => {
    expect(reviewRequestState({ status: "in_progress", review_requested_at: null }, LINK)).toBe(
      "not_completed",
    );
    expect(reviewRequestState({ status: "completed", review_requested_at: null }, "")).toBe(
      "needs_link",
    );
    expect(reviewRequestState({ status: "completed", review_requested_at: null }, null)).toBe(
      "needs_link",
    );
    expect(reviewRequestState({ status: "completed", review_requested_at: null }, LINK)).toBe(
      "ready",
    );
    // The sent stamp wins even if the link is later cleared: asked once.
    expect(
      reviewRequestState({ status: "completed", review_requested_at: "2026-12-06T15:00:00Z" }, ""),
    ).toBe("sent");
  });
});

describe("review request message", () => {
  const message = buildReviewRequestMessage({
    customerName: "Maria Piega",
    work: plainWorkDescription("Tile Roof Replacement", null),
    reviewUrl: LINK,
    companyName: "Roofer Masters",
    companyPhone: "305-942-3093",
  });

  it("greets the homeowner by first name and thanks them", () => {
    expect(message.body.startsWith("Hi Maria,")).toBe(true);
    expect(message.body).toContain("Thank you for trusting Roofer Masters");
    expect(message.subject).toContain("Maria");
  });

  it("names the work in plain words", () => {
    expect(message.body).toContain("your tile roof replacement");
  });

  it("carries exactly one ask, with the review link and the company phone", () => {
    expect(message.body).toContain(LINK);
    expect(message.body.match(/Google review/g)).toHaveLength(1);
    expect(message.body).toContain("305-942-3093");
  });

  it("contains none of the banned claims", () => {
    for (const pattern of REVIEW_REQUEST_BANNED_PATTERNS) {
      expect(pattern.test(message.body)).toBe(false);
      expect(pattern.test(message.subject)).toBe(false);
    }
    expect(reviewCopyIsClean(message.body)).toBe(true);
    expect(message.body.toLowerCase()).not.toContain("free");
    expect(message.body.toLowerCase()).not.toContain("licensed");
    expect(message.body.toLowerCase()).not.toContain("insured");
  });

  it("falls back gracefully without a customer name", () => {
    const anon = buildReviewRequestMessage({
      customerName: "",
      work: "roof project",
      reviewUrl: LINK,
    });
    expect(anon.body.startsWith("Hi there,")).toBe(true);
    expect(anon.subject).not.toContain("undefined");
  });

  it("refuses to compose without a usable link", () => {
    expect(() =>
      buildReviewRequestMessage({ customerName: "Maria", work: "roof project", reviewUrl: "" }),
    ).toThrow();
    expect(() =>
      buildReviewRequestMessage({
        customerName: "Maria",
        work: "roof project",
        reviewUrl: "not a url",
      }),
    ).toThrow();
  });

  it("refuses copy that smuggles in a banned claim", () => {
    expect(() =>
      buildReviewRequestMessage({
        customerName: "Maria",
        work: "licensed and insured roof inspection",
        reviewUrl: LINK,
      }),
    ).toThrow();
  });
});

describe("plain work description", () => {
  it("prefers the job title, mid-sentence case", () => {
    expect(plainWorkDescription("Metal Roof Installation", "Roof Replacement")).toBe(
      "metal roof installation",
    );
  });

  it("keeps acronyms intact while sentence-casing the rest", () => {
    expect(plainWorkDescription("TPO Roofing", null)).toBe("TPO roofing");
  });

  it("falls back to the service, then to a plain phrase", () => {
    expect(plainWorkDescription("", "Roof Replacement")).toBe("roof replacement");
    expect(plainWorkDescription(null, null)).toBe("roof project");
    expect(plainWorkDescription("  ", " ")).toBe("roof project");
  });

  it("never echoes test labels or banned wording from the source fields", () => {
    expect(plainWorkDescription("TEST Metal Roof Installation - Walkthrough", null)).toBe(
      "roof project",
    );
    // "Free Roof Inspection" is a real lead-service value; it must not
    // leak free-offer wording into the message.
    expect(plainWorkDescription("", "Free Roof Inspection")).toBe("roof project");
  });
});

describe("review link validation", () => {
  it("accepts real https review links", () => {
    expect(isUsableReviewUrl(LINK)).toBe(true);
    expect(isUsableReviewUrl("https://www.google.com/maps/place/example")).toBe(true);
    expect(isUsableReviewUrl("  https://g.page/r/abc  ")).toBe(true);
  });

  it("rejects blanks, non-https and half-pasted text", () => {
    expect(isUsableReviewUrl("")).toBe(false);
    expect(isUsableReviewUrl(null)).toBe(false);
    expect(isUsableReviewUrl(undefined)).toBe(false);
    expect(isUsableReviewUrl("http://g.page/r/abc")).toBe(false);
    expect(isUsableReviewUrl("g.page/r/abc")).toBe(false);
    expect(isUsableReviewUrl("https://localhost")).toBe(false);
  });
});

describe("one-tap deep links", () => {
  const message = buildReviewRequestMessage({
    customerName: "Maria Piega",
    work: "tile roof replacement",
    reviewUrl: LINK,
  });

  it("builds an sms link with the normalized phone and encoded body", () => {
    const href = reviewSmsHref("(305) 555-0134", message.body);
    expect(href.startsWith("sms:13055550134?")).toBe(true);
    expect(href).toContain(encodeURIComponent("Hi Maria,"));
    expect(href).not.toContain("Hi Maria,");
  });

  it("builds a mailto draft with subject and body", () => {
    const href = reviewMailtoHref("maria@example.com", message);
    expect(href.startsWith("mailto:maria@example.com?subject=")).toBe(true);
    expect(href).toContain(encodeURIComponent(message.subject));
    expect(href).toContain(encodeURIComponent(LINK));
  });

  it("builds a WhatsApp link like proposal sharing does", () => {
    const href = reviewWhatsAppHref("3055550134", message.body);
    expect(href.startsWith("https://wa.me/13055550134?text=")).toBe(true);
  });
});

describe("sent record", () => {
  it("names the job and channel for the customer activity feed", () => {
    expect(reviewRequestActivityBody("Tile Roof Replacement", "WhatsApp")).toBe(
      'Google review request sent for "Tile Roof Replacement" via WhatsApp.',
    );
  });

  it("greets by first name only", () => {
    expect(greetingName("Maria Piega")).toBe("Maria");
    expect(greetingName("  ")).toBe("");
    expect(greetingName(null)).toBe("");
  });
});
