/**
 * Product Suggestions — the shared board where CRM companies tell
 * the platform what to build (migration 0116). This module is the
 * pure half: vocabulary, validation, the vote rules and the board
 * ordering. The database work lives in suggestions.server.ts behind
 * the role-checked server functions (suggestions.functions.ts).
 *
 * The board is shared on purpose: every company member can read
 * every suggestion and its vote count, because a vote total is only
 * a real demand signal if the whole market can see it and add to
 * it. What is shared is only what an author chose to post — the
 * suggestion text, its kind, its status, its vote count and the
 * authoring company's name. Who voted is never exposed; the server
 * sends counts, not voters.
 */

export const SUGGESTION_KINDS = ["feature", "question", "other"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export const SUGGESTION_STATUSES = ["new", "planned", "built", "not_planned"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export const SUGGESTION_KIND_LABELS: Record<SuggestionKind, string> = {
  feature: "Feature request",
  question: "Question",
  other: "Other",
};

export const SUGGESTION_STATUS_LABELS: Record<SuggestionStatus, string> = {
  new: "New",
  planned: "Planned",
  built: "Built",
  not_planned: "Not planned",
};

export const SUGGESTION_TITLE_MAX = 160;
export const SUGGESTION_TITLE_MIN = 3;
export const SUGGESTION_BODY_MAX = 4000;

/**
 * The platform operator's own company. There is no platform-admin
 * concept in the schema (the `admin` user role is a company owner
 * role), so suggestion status changes are gated to owner/admin
 * members of this company — Roofer Masters runs the platform.
 */
export const PLATFORM_COMPANY_SLUG = "roofer-masters";
export const PLATFORM_REVIEWER_ROLES = ["owner", "admin"] as const;

export type SuggestionRow = {
  id: string;
  company_id: string;
  author_user_id: string;
  title: string;
  body: string;
  kind: SuggestionKind;
  status: SuggestionStatus;
  created_at: string;
};

export type SuggestionBoardRow = {
  id: string;
  companyId: string;
  companyName: string;
  authorUserId: string;
  title: string;
  body: string;
  kind: SuggestionKind;
  status: SuggestionStatus;
  voteCount: number;
  /** The viewing user has voted on this suggestion. */
  viewerVoted: boolean;
  /** The viewing user wrote this suggestion (so they cannot vote). */
  viewerOwns: boolean;
  createdAt: string;
};

export function isSuggestionKind(value: unknown): value is SuggestionKind {
  return typeof value === "string" && (SUGGESTION_KINDS as readonly string[]).includes(value);
}

export function isSuggestionStatus(value: unknown): value is SuggestionStatus {
  return typeof value === "string" && (SUGGESTION_STATUSES as readonly string[]).includes(value);
}

/**
 * Validate + normalize a new suggestion. Returns the trimmed values
 * or throws the plain-language error the form shows. The limits
 * mirror the database checks (migration 0116) so a rejection never
 * depends on which layer catches it first.
 */
export function validateSuggestionInput(input: { title: unknown; body: unknown; kind: unknown }): {
  title: string;
  body: string;
  kind: SuggestionKind;
} {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (title.length < SUGGESTION_TITLE_MIN)
    throw new Error(`Give your suggestion a title of at least ${SUGGESTION_TITLE_MIN} characters`);
  if (title.length > SUGGESTION_TITLE_MAX)
    throw new Error(`Keep the title to ${SUGGESTION_TITLE_MAX} characters or fewer`);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (body.length > SUGGESTION_BODY_MAX)
    throw new Error(`Keep the details to ${SUGGESTION_BODY_MAX} characters or fewer`);
  if (!isSuggestionKind(input.kind)) throw new Error("Choose what kind of suggestion this is");
  return { title, body, kind: input.kind };
}

/**
 * The no-self-vote rule: a user can vote on other companies'
 * suggestions, never on their own — a suggestion's author already
 * counts as its strongest supporter, and self-votes would let one
 * company inflate its own demand signal.
 */
export function canVoteOnSuggestion(viewerUserId: string, suggestion: { author_user_id: string }) {
  return viewerUserId !== suggestion.author_user_id;
}

/**
 * Board order: most votes first (the demand ranking Fredy reads),
 * newest first inside a tie, id as the final stable tiebreak so the
 * order never jitters between loads.
 */
export function sortSuggestions<T extends { voteCount: number; createdAt: string; id: string }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    if (b.voteCount !== a.voteCount) return b.voteCount - a.voteCount;
    const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (byTime !== 0) return byTime;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Shape one board row for a viewer: aggregate the vote rows into a
 * count plus the viewer's own vote state. Voter identities are
 * consumed here and never leave the server.
 */
export function toBoardRow(input: {
  suggestion: SuggestionRow;
  companyName: string;
  votes: readonly { user_id: string }[];
  viewerUserId: string;
}): SuggestionBoardRow {
  const { suggestion, companyName, votes, viewerUserId } = input;
  return {
    id: suggestion.id,
    companyId: suggestion.company_id,
    companyName,
    authorUserId: suggestion.author_user_id,
    title: suggestion.title,
    body: suggestion.body,
    kind: suggestion.kind,
    status: suggestion.status,
    voteCount: votes.length,
    viewerVoted: votes.some((vote) => vote.user_id === viewerUserId),
    viewerOwns: suggestion.author_user_id === viewerUserId,
    createdAt: suggestion.created_at,
  };
}
