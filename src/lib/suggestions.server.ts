// tenant-audit: reviewed — the Product Suggestions board core
// (migration 0116). Every function receives the service-role
// client from suggestions.functions.ts and a caller user id that
// came from the authenticated session — never from input. The
// caller's company is resolved from their own membership row; a
// vote always records the VOTER's resolved company; status writes
// additionally require owner/admin membership in the platform
// operator's company (slug in suggestions.ts — there is no
// platform-admin role in the schema). Suggestion READS are the
// one deliberate cross-company surface in the CRM: the board is
// shared by design (see the migration header), and even there the
// server returns vote counts and the viewer's own vote state —
// never who voted.
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveCompanyContext } from "./company-context";
import {
  PLATFORM_COMPANY_SLUG,
  PLATFORM_REVIEWER_ROLES,
  canVoteOnSuggestion,
  isSuggestionStatus,
  sortSuggestions,
  toBoardRow,
  validateSuggestionInput,
  type SuggestionBoardRow,
  type SuggestionRow,
  type SuggestionStatus,
} from "./suggestions";

const SUGGESTION_COLUMNS =
  "id,company_id,author_user_id,title,body,kind,status,created_at" as const;

type Caller = { companyId: string; role: string };

/** Resolve the caller's one company from their own memberships. */
async function resolveCaller(admin: SupabaseClient, userId: string): Promise<Caller> {
  const { data, error } = await admin
    .from("crm_company_memberships")
    .select("company_id, user_id, role")
    .eq("user_id", userId);
  if (error) throw new Error("Could not verify your company membership");
  const resolved = resolveCompanyContext(userId, data ?? []);
  if (!resolved.ok) throw new Error("Could not resolve your company");
  return { companyId: resolved.companyId, role: resolved.role };
}

/**
 * Platform reviewer = owner/admin member of the platform
 * operator's own company (Roofer Masters). Everyone else's status
 * controls simply never render, and this check runs again on the
 * server for every status write.
 */
export async function isPlatformReviewer(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data: company, error: companyError } = await admin
    .from("crm_companies")
    .select("id")
    .eq("slug", PLATFORM_COMPANY_SLUG)
    .maybeSingle();
  if (companyError || !company) return false;
  const { data: membership, error } = await admin
    .from("crm_company_memberships")
    .select("role")
    .eq("company_id", (company as { id: string }).id)
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !membership) return false;
  return (PLATFORM_REVIEWER_ROLES as readonly string[]).includes(
    (membership as { role: string }).role,
  );
}

export type SuggestionBoard = {
  rows: SuggestionBoardRow[];
  viewerCompanyId: string;
  isPlatformReviewer: boolean;
};

/** The whole board for one viewer: every company's suggestions,
 * vote counts, the viewer's own vote/ownership flags, and whether
 * the viewer is a platform reviewer (their status controls). */
export async function listSuggestionBoard(
  admin: SupabaseClient,
  userId: string,
): Promise<SuggestionBoard> {
  const caller = await resolveCaller(admin, userId);
  const reviewer = await isPlatformReviewer(admin, userId);
  const { data: suggestions, error: suggestionsError } = await admin
    .from("crm_suggestions")
    .select(SUGGESTION_COLUMNS)
    .order("created_at", { ascending: false });
  if (suggestionsError) throw new Error("Could not load the suggestions board");
  const { data: companies, error: companiesError } = await admin
    .from("crm_companies")
    .select("id,name");
  if (companiesError) throw new Error("Could not load the suggestions board");
  const { data: votes, error: votesError } = await admin
    .from("crm_suggestion_votes")
    .select("suggestion_id,user_id");
  if (votesError) throw new Error("Could not load the suggestions board");

  const companyNames = new Map(
    ((companies ?? []) as { id: string; name: string }[]).map((c) => [c.id, c.name]),
  );
  const votesBySuggestion = new Map<string, { user_id: string }[]>();
  for (const vote of (votes ?? []) as { suggestion_id: string; user_id: string }[]) {
    const list = votesBySuggestion.get(vote.suggestion_id) ?? [];
    list.push({ user_id: vote.user_id });
    votesBySuggestion.set(vote.suggestion_id, list);
  }
  const rows = sortSuggestions(
    ((suggestions ?? []) as SuggestionRow[]).map((suggestion) =>
      toBoardRow({
        suggestion,
        companyName: companyNames.get(suggestion.company_id) ?? "A roofing company",
        votes: votesBySuggestion.get(suggestion.id) ?? [],
        viewerUserId: userId,
      }),
    ),
  );
  return { rows, viewerCompanyId: caller.companyId, isPlatformReviewer: reviewer };
}

/** Create a suggestion under the caller's own company. */
export async function createSuggestionRecord(
  admin: SupabaseClient,
  userId: string,
  input: { title: unknown; body: unknown; kind: unknown },
): Promise<SuggestionBoardRow> {
  const caller = await resolveCaller(admin, userId);
  const clean = validateSuggestionInput(input);
  const { data, error } = await admin
    .from("crm_suggestions")
    .insert({
      company_id: caller.companyId,
      author_user_id: userId,
      title: clean.title,
      body: clean.body,
      kind: clean.kind,
    })
    .select(SUGGESTION_COLUMNS)
    .single();
  if (error || !data) throw new Error("Could not post your suggestion");
  const { data: company } = await admin
    .from("crm_companies")
    .select("name")
    .eq("id", caller.companyId)
    .maybeSingle();
  return toBoardRow({
    suggestion: data as SuggestionRow,
    companyName: (company as { name?: string } | null)?.name ?? "A roofing company",
    votes: [],
    viewerUserId: userId,
  });
}

/**
 * Vote on another company's suggestion, or take the vote back.
 * Self-votes are refused here (and one-vote-per-user is also a
 * database UNIQUE constraint, so a raced double insert lands as
 * "already voted", not as two votes).
 */
export async function toggleSuggestionVote(
  admin: SupabaseClient,
  userId: string,
  suggestionId: string,
): Promise<{ suggestionId: string; voted: boolean; voteCount: number }> {
  const caller = await resolveCaller(admin, userId);
  const { data: suggestion, error: suggestionError } = await admin
    .from("crm_suggestions")
    .select("id,author_user_id")
    .eq("id", suggestionId)
    .maybeSingle();
  if (suggestionError || !suggestion) throw new Error("That suggestion no longer exists");
  if (!canVoteOnSuggestion(userId, suggestion as { author_user_id: string }))
    throw new Error("You can't vote on your own suggestion — your post is your vote");

  const { data: existing, error: existingError } = await admin
    .from("crm_suggestion_votes")
    .select("id")
    .eq("suggestion_id", suggestionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (existingError) throw new Error("Could not record your vote");

  let voted: boolean;
  if (existing) {
    const { error: deleteError } = await admin
      .from("crm_suggestion_votes")
      .delete()
      .eq("id", (existing as { id: string }).id);
    if (deleteError) throw new Error("Could not remove your vote");
    voted = false;
  } else {
    const { error: insertError } = await admin.from("crm_suggestion_votes").insert({
      suggestion_id: suggestionId,
      company_id: caller.companyId,
      user_id: userId,
    });
    if (insertError && (insertError as { code?: string }).code !== "23505")
      throw new Error("Could not record your vote");
    voted = true;
  }

  const { data: allVotes, error: countError } = await admin
    .from("crm_suggestion_votes")
    .select("id")
    .eq("suggestion_id", suggestionId);
  if (countError) throw new Error("Could not record your vote");
  return { suggestionId, voted, voteCount: (allVotes ?? []).length };
}

/**
 * Set a suggestion's status — platform reviewers only. The new
 * status is visible on the board; NO notification is sent or
 * claimed (this feature has no email path at all).
 */
export async function setSuggestionStatus(
  admin: SupabaseClient,
  userId: string,
  suggestionId: string,
  status: unknown,
): Promise<{ suggestionId: string; status: SuggestionStatus }> {
  if (!isSuggestionStatus(status)) throw new Error("Choose a valid status");
  if (!(await isPlatformReviewer(admin, userId)))
    throw new Error("Only the Roofer Masters team can set a suggestion's status");
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("crm_suggestions")
    .update({ status, status_updated_at: now, updated_at: now })
    .eq("id", suggestionId)
    .select("id,status")
    .single();
  if (error || !data) throw new Error("Could not update that suggestion");
  return { suggestionId, status: (data as { status: SuggestionStatus }).status };
}
