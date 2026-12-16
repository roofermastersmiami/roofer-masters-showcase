/**
 * One-tap Google review requests (CRM improvement #5).
 *
 * Reviews are the single biggest lever for the company's Google ranking,
 * and the moment to ask is the day the job finishes, while the homeowner
 * is happiest. When a job's status becomes "completed" (the terminal
 * JOB_STATUSES value in crm-foundation.ts), the job detail surfaces this
 * ready-made request: a short, warm message to the homeowner carrying
 * the company's Google review link, sendable with one tap.
 *
 * Sending follows the CRM's established proposal-sharing rule: the CRM
 * has no verified sending service (email secrets are still a pending
 * owner step, and there is no SMS service at all), so a tap opens the
 * owner's own text / email / WhatsApp app with the message prefilled, or
 * copies it — a draft is opened, never a delivery claimed. The owner
 * then marks the request as sent, which stamps roof_jobs.
 * review_requested_at (migration 0094); that stamp is the one record of
 * the ask, so the homeowner is never asked twice.
 *
 * The review link itself is company data, not code: it lives on the
 * company's crm_company_branding row (google_review_url, migration
 * 0094), pasted once by the owner. Nothing here invents a Google URL.
 *
 * Copy rules (hard): friendly and short, thanks the homeowner by name,
 * names the work in plain words, one clear ask with the link. Never any
 * years-of-experience claim, free-offer wording, or licensed/insured
 * claim — REVIEW_REQUEST_BANNED_PATTERNS below is the enforced list, and
 * the composed message is checked against it before it can be shown.
 */
import type { JobStatus } from "./crm-foundation";

/** crm_activity kind written alongside the sent stamp (customer feed). */
export const REVIEW_REQUEST_ACTIVITY_KIND = "review_request";

/** The job-completion state that makes a review request due. */
export const REVIEW_REQUEST_JOB_STATUS: JobStatus = "completed";

export type ReviewRequestState =
  /** Job is not finished yet — no request is prepared. */
  | "not_completed"
  /** Finished, link set, not asked yet — the one-tap actions show. */
  | "ready"
  /** Finished but the company has no review link pasted in yet. */
  | "needs_link"
  /** Already asked — show the date, never the send actions again. */
  | "sent";

export type ReviewRequestJob = {
  status: string;
  /** roof_jobs.review_requested_at (migration 0094); null = not asked. */
  review_requested_at?: string | null;
};

/**
 * Where a job stands on its review request. The trigger is the status
 * alone: only a completed job can be "ready"/"needs_link"/"sent", and
 * the sent stamp wins over everything so a homeowner is asked once.
 */
export function reviewRequestState(
  job: ReviewRequestJob,
  reviewUrl: string | null | undefined,
): ReviewRequestState {
  if (job.review_requested_at) return "sent";
  if (job.status !== REVIEW_REQUEST_JOB_STATUS) return "not_completed";
  return isUsableReviewUrl(reviewUrl) ? "ready" : "needs_link";
}

/** True exactly when the one-tap request should be offered for a job. */
export function reviewRequestDue(job: ReviewRequestJob): boolean {
  return job.status === REVIEW_REQUEST_JOB_STATUS && !job.review_requested_at;
}

/**
 * Claims that must never appear in a review request. Enforced on the
 * composed message (and on any job/service wording folded into it) so a
 * stray title can never smuggle one in.
 */
export const REVIEW_REQUEST_BANNED_PATTERNS: readonly RegExp[] = [
  /\bfree\b[^.]*\b(inspection|estimate|quote)\b/i,
  /\b\d+\s*\+?\s*years?\b[^.]*\b(experience|in business)\b/i,
  /\byears?\s+of\s+experience\b/i,
  /\blicensed\b/i,
  /\binsured\b/i,
];

/** True when the text carries none of the banned claims. */
export function reviewCopyIsClean(text: string): boolean {
  return !REVIEW_REQUEST_BANNED_PATTERNS.some((pattern) => pattern.test(text));
}

/** First name for the greeting; "" when the name is missing/blank. */
export function greetingName(fullName: string | null | undefined): string {
  const first = (fullName ?? "").trim().split(/\s+/)[0] ?? "";
  return first;
}

/** Sentence-case a label for mid-sentence use ("Metal Roof Installation" → "metal roof installation"); all-caps acronyms ("TPO") keep their capitals. */
function midSentence(label: string): string {
  return label
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((word) => (/^[A-Z]{2,}$/.test(word) ? word : word.toLowerCase()))
    .join(" ");
}

/**
 * The work done, in plain words, for "thank you for trusting us with
 * your ___": the job title first, then the lead's service, then a plain
 * fallback. Internal/test labels and any wording carrying a banned
 * claim are skipped, never echoed into the message.
 */
export function plainWorkDescription(
  jobTitle: string | null | undefined,
  service: string | null | undefined,
): string {
  for (const candidate of [jobTitle, service]) {
    const text = (candidate ?? "").trim();
    if (!text) continue;
    if (/^test\b/i.test(text)) continue;
    if (!reviewCopyIsClean(text)) continue;
    return midSentence(text);
  }
  return "roof project";
}

/**
 * A pasted review link is usable when it is a real https URL. Anything
 * else (blank, half-pasted, non-web text) counts as "not set", so the
 * UI asks for the link instead of composing a broken message.
 */
export function isUsableReviewUrl(value: string | null | undefined): boolean {
  const text = (value ?? "").trim();
  if (!text) return false;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && url.hostname.includes(".");
  } catch {
    return false;
  }
}

export type ReviewRequestMessage = { subject: string; body: string };

/**
 * Compose the request. Warm and short, by name, naming the work, one
 * ask with the link. Throws on a banned claim or an unusable link so a
 * bad message can never reach the send actions.
 */
export function buildReviewRequestMessage(input: {
  customerName: string | null | undefined;
  work: string;
  reviewUrl: string;
  companyName?: string;
  companyPhone?: string;
}): ReviewRequestMessage {
  // White-label rule (Dec 14 2026): the request carries the SENDING
  // company's own name and phone. No platform fallback — an unset
  // name reads as "your roofing company", and an unset phone simply
  // drops out of the sign-off instead of printing another company's
  // number.
  const company = (input.companyName ?? "").trim() || "your roofing company";
  const phone = (input.companyPhone ?? "").trim();
  const reviewUrl = input.reviewUrl.trim();
  if (!isUsableReviewUrl(reviewUrl)) throw new Error("A valid Google review link is required");
  const first = greetingName(input.customerName);
  const work = input.work.trim() || "roof project";
  const subject = first ? `Thank you, ${first} — from ${company}` : `Thank you — from ${company}`;
  const body = [
    first ? `Hi ${first},` : "Hi there,",
    "",
    `Thank you for trusting ${company} with your ${work}. We worked hard to get it right, and we hope you love how it turned out.`,
    "",
    `If you have a minute, would you leave us a quick Google review? It helps our neighbors find us when they need a roofer, and it means a lot to our whole crew:`,
    "",
    reviewUrl,
    "",
    "Thanks again,",
    company,
    ...(phone ? [phone] : []),
  ].join("\n");
  if (!reviewCopyIsClean(subject) || !reviewCopyIsClean(body))
    throw new Error("Review request copy failed the banned-claims check");
  return { subject, body };
}

/** Digits-only phone for deep links, US country code added for 10-digit numbers (same rule as proposal sharing). */
export function deepLinkPhone(phone: string | null | undefined): string {
  return (phone ?? "").replace(/\D/g, "").replace(/^(\d{10})$/, "1$1");
}

/** One tap → the owner's texting app, message prefilled. */
export function reviewSmsHref(phone: string | null | undefined, body: string): string {
  const digits = deepLinkPhone(phone);
  return `sms:${digits}?&body=${encodeURIComponent(body)}`;
}

/** One tap → the owner's email app, draft prefilled (the proposal-sharing pattern). */
export function reviewMailtoHref(
  email: string | null | undefined,
  message: ReviewRequestMessage,
): string {
  return `mailto:${(email ?? "").trim()}?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(message.body)}`;
}

/** One tap → WhatsApp with the message prefilled (the proposal-sharing pattern). */
export function reviewWhatsAppHref(phone: string | null | undefined, body: string): string {
  return `https://wa.me/${deepLinkPhone(phone)}?text=${encodeURIComponent(body)}`;
}

/** Activity-feed line recorded when the owner marks the request sent. */
export function reviewRequestActivityBody(jobTitle: string, channelLabel: string): string {
  const title = jobTitle.trim() || "the finished job";
  return `Google review request sent for "${title}" via ${channelLabel}.`;
}
