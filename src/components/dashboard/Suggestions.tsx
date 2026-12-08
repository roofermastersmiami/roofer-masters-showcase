import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowBigUp, Lightbulb, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  createSuggestion,
  listSuggestions,
  setSuggestionStatusFn,
  toggleSuggestionVoteFn,
} from "@/lib/suggestions.functions";
import {
  SUGGESTION_KINDS,
  SUGGESTION_STATUSES,
  type SuggestionKind,
  type SuggestionStatus,
} from "@/lib/suggestions";
import { fillUiText, type UiStringKey } from "@/lib/ui-language";
import { useUiLanguage } from "./CrmContext";
import { cn } from "@/lib/utils";

const BOARD_KEY = ["suggestions-board"] as const;

const KIND_KEYS: Record<SuggestionKind, UiStringKey> = {
  feature: "suggKindFeature",
  question: "suggKindQuestion",
  other: "suggKindOther",
};

const STATUS_KEYS: Record<SuggestionStatus, UiStringKey> = {
  new: "suggStatusNew",
  planned: "suggStatusPlanned",
  built: "suggStatusBuilt",
  not_planned: "suggStatusNotPlanned",
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

/**
 * Suggestions — the shared product board (migration 0116). Every
 * company posts what it needs and votes on what other companies
 * posted; the board is sorted by votes, so the most-wanted items
 * sit on top. Roofer Masters (the platform operator) sees the same
 * board plus status controls — Planned / Built / Not planned — so
 * roofers can watch their ideas move. Statuses appear on the board
 * only; no email or notification is sent or claimed. All chrome
 * renders through the UI language table (sugg* keys); suggestion
 * titles and bodies are user text and are never translated.
 */
export function Suggestions() {
  const { t } = useUiLanguage();
  const qc = useQueryClient();
  const loadBoard = useServerFn(listSuggestions);
  const postSuggestion = useServerFn(createSuggestion);
  const toggleVote = useServerFn(toggleSuggestionVoteFn);
  const setStatus = useServerFn(setSuggestionStatusFn);

  const board = useQuery({ queryKey: BOARD_KEY, queryFn: () => loadBoard() });

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<SuggestionKind>("feature");
  const [formError, setFormError] = useState("");
  const [kindFilter, setKindFilter] = useState<SuggestionKind | "all">("all");
  const [statusFilter, setStatusFilter] = useState<SuggestionStatus | "all">("all");

  const create = useMutation({
    mutationFn: () => postSuggestion({ data: { title, body, kind } }),
    onSuccess: async () => {
      setTitle("");
      setBody("");
      setKind("feature");
      setFormError("");
      toast.success(t("suggPostedToast"));
      await qc.invalidateQueries({ queryKey: BOARD_KEY });
    },
    onError: (error) => setFormError(errorMessage(error)),
  });

  const vote = useMutation({
    mutationFn: (suggestionId: string) => toggleVote({ data: { suggestion_id: suggestionId } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: BOARD_KEY });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const statusChange = useMutation({
    mutationFn: (input: { suggestionId: string; status: SuggestionStatus }) =>
      setStatus({ data: { suggestion_id: input.suggestionId, status: input.status } }),
    onSuccess: async () => {
      toast.success(t("suggStatusUpdatedToast"));
      await qc.invalidateQueries({ queryKey: BOARD_KEY });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const rows = (board.data?.rows ?? []).filter(
    (row) =>
      (kindFilter === "all" || row.kind === kindFilter) &&
      (statusFilter === "all" || row.status === statusFilter),
  );
  const reviewer = board.data?.isPlatformReviewer ?? false;

  return (
    <div className="grid gap-6">
      <div>
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <Lightbulb className="size-5" /> {t("navSuggestions")}
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("suggIntro")}</p>
      </div>

      {reviewer && (
        <p role="status" className="border border-border bg-muted px-4 py-3 text-sm">
          <strong>{t("suggReviewerBannerTitle")}</strong> {t("suggReviewerBanner")}
        </p>
      )}

      <form
        className="grid gap-3 border border-border bg-card p-4"
        onSubmit={(event) => {
          event.preventDefault();
          setFormError("");
          create.mutate();
        }}
      >
        <h3 className="font-bold">{t("suggFormTitle")}</h3>
        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <Input
            aria-label={t("suggTitleAria")}
            placeholder={t("suggTitlePlaceholder")}
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
          <select
            aria-label={t("suggKindAria")}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={kind}
            onChange={(event) => setKind(event.target.value as SuggestionKind)}
          >
            {SUGGESTION_KINDS.map((value) => (
              <option key={value} value={value}>
                {t(KIND_KEYS[value])}
              </option>
            ))}
          </select>
        </div>
        <Textarea
          aria-label={t("suggDetailsAria")}
          placeholder={t("suggDetailsPlaceholder")}
          value={body}
          maxLength={4000}
          rows={3}
          onChange={(event) => setBody(event.target.value)}
        />
        {formError && (
          <p role="alert" className="text-sm font-semibold text-destructive">
            {formError}
          </p>
        )}
        <div>
          <Button type="submit" disabled={create.isPending}>
            <Send /> {create.isPending ? t("suggPosting") : t("suggPost")}
          </Button>
        </div>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase text-muted-foreground">{t("suggShow")}</span>
        {(["all", ...SUGGESTION_KINDS] as const).map((value) => (
          <Button
            key={value}
            size="sm"
            variant={kindFilter === value ? "default" : "outline"}
            onClick={() => setKindFilter(value)}
          >
            {value === "all" ? t("suggFilterAll") : t(KIND_KEYS[value])}
          </Button>
        ))}
        <span className="ml-2 text-xs font-bold uppercase text-muted-foreground">
          {t("suggStatusFilter")}
        </span>
        {(["all", ...SUGGESTION_STATUSES] as const).map((value) => (
          <Button
            key={value}
            size="sm"
            variant={statusFilter === value ? "default" : "outline"}
            onClick={() => setStatusFilter(value)}
          >
            {value === "all" ? t("suggFilterAnyStatus") : t(STATUS_KEYS[value])}
          </Button>
        ))}
      </div>

      {board.isPending ? (
        <p className="py-10 text-center text-muted-foreground">{t("suggLoading")}</p>
      ) : board.isError ? (
        <p role="alert" className="py-10 text-center text-destructive">
          {t("suggLoadFailed")}
        </p>
      ) : rows.length === 0 ? (
        <p className="border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
          {board.data?.rows.length ? t("suggEmptyFiltered") : t("suggEmptyBoard")}
        </p>
      ) : (
        <div className="grid gap-3">
          {rows.map((row) => (
            <article key={row.id} className="flex gap-4 border border-border bg-card p-4">
              <div className="flex flex-col items-center gap-1">
                {row.viewerOwns ? (
                  <span
                    title={t("suggOwnBadgeTitle")}
                    className="flex flex-col items-center rounded-md border border-border px-2 py-1 text-muted-foreground"
                  >
                    <ArrowBigUp className="size-5" />
                    <span className="text-sm font-bold">{row.voteCount}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-pressed={row.viewerVoted}
                    aria-label={fillUiText(t(row.viewerVoted ? "suggUnvoteAria" : "suggVoteAria"), {
                      title: row.title,
                    })}
                    title={row.viewerVoted ? t("suggUnvoteTitle") : t("suggVoteTitle")}
                    disabled={vote.isPending && vote.variables === row.id}
                    onClick={() => vote.mutate(row.id)}
                    className={cn(
                      "flex flex-col items-center rounded-md border px-2 py-1 transition-colors",
                      row.viewerVoted
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border hover:bg-muted",
                    )}
                  >
                    <ArrowBigUp className="size-5" />
                    <span className="text-sm font-bold">{row.voteCount}</span>
                  </button>
                )}
                <span className="text-[10px] uppercase text-muted-foreground">
                  {row.voteCount === 1 ? t("suggVoteOne") : t("suggVoteMany")}
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="font-bold">{row.title}</h4>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold">
                    {t(KIND_KEYS[row.kind])}
                  </span>
                  {row.status !== "new" && (
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                        row.status === "built"
                          ? "bg-primary text-primary-foreground"
                          : row.status === "planned"
                            ? "bg-accent text-accent-foreground"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {t(STATUS_KEYS[row.status])}
                    </span>
                  )}
                  {row.viewerOwns && (
                    <span className="text-[11px] font-semibold uppercase text-muted-foreground">
                      {t("suggYourSuggestion")}
                    </span>
                  )}
                </div>
                {row.body && <p className="mt-1 whitespace-pre-wrap text-sm">{row.body}</p>}
                <p className="mt-2 text-xs text-muted-foreground">
                  {row.companyName} · {new Date(row.createdAt).toLocaleDateString()}
                </p>
                {reviewer && (
                  <label className="mt-3 flex items-center gap-2 text-xs font-semibold">
                    {t("suggStatusLabel")}
                    <select
                      aria-label={fillUiText(t("suggStatusAria"), { title: row.title })}
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                      value={row.status}
                      disabled={statusChange.isPending}
                      onChange={(event) =>
                        statusChange.mutate({
                          suggestionId: row.id,
                          status: event.target.value as SuggestionStatus,
                        })
                      }
                    >
                      {SUGGESTION_STATUSES.map((value) => (
                        <option key={value} value={value}>
                          {t(STATUS_KEYS[value])}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
