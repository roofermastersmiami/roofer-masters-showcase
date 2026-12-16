import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Mail, MessageSquareText, Star } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  buildReviewRequestMessage,
  isUsableReviewUrl,
  plainWorkDescription,
  reviewMailtoHref,
  reviewRequestActivityBody,
  reviewRequestState,
  reviewSmsHref,
  reviewWhatsAppHref,
  REVIEW_REQUEST_ACTIVITY_KIND,
  type ReviewRequestJob,
} from "@/lib/review-request";
import type { Job } from "./operations-data";
import type { Lead } from "./data";
import { useRoles } from "./RolesContext";
import { companyIdentityQuery } from "@/lib/company-identity";

// review_requested_at (roof_jobs) and google_review_url
// (crm_company_branding) arrive with migration 0094; the generated
// Supabase types pick them up when the migration is applied and types
// are regenerated. Until then these two reads/writes go through the
// same scoped untyped handle the calendar uses for its 0089 columns.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

type JobWithReviewStamp = Job & { review_requested_at?: string | null };

const reviewLinkQuery = (companyId: string) => ({
  queryKey: ["company-review-link", companyId],
  queryFn: async (): Promise<string> => {
    const { data, error } = await db
      .from("crm_company_branding")
      .select("google_review_url")
      .eq("company_id", companyId)
      .maybeSingle();
    if (error) throw error;
    return typeof data?.google_review_url === "string" ? data.google_review_url : "";
  },
});

/**
 * The one-tap Google review request for a finished job (CRM improvement
 * #5). Renders only on a completed job: the request is composed at
 * render time from the homeowner, the work and the company's saved
 * Google review link (src/lib/review-request.ts has the rules). The
 * send buttons open the owner's own text / WhatsApp / email app with
 * the message prefilled — the CRM has no verified sending service, so
 * nothing here claims a delivery; "Mark as sent" is the owner's own
 * confirmation and stamps the job so the homeowner is never asked
 * twice.
 */
export function ReviewRequest({ job, lead }: { job: Job; lead: Lead | undefined }) {
  const roles = useRoles();
  const qc = useQueryClient();
  const stamped = job as JobWithReviewStamp;
  const link = useQuery({
    ...reviewLinkQuery(job.company_id),
    enabled: job.status === "completed",
  });
  const [linkDraft, setLinkDraft] = useState("");
  const [editingLink, setEditingLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState<string | null>(null);

  if (job.status !== "completed") return null;

  const reviewUrl = link.data ?? "";
  const state = reviewRequestState(
    stamped as ReviewRequestJob,
    link.isLoading ? undefined : reviewUrl,
  );

  async function saveLink() {
    const url = linkDraft.trim();
    if (!isUsableReviewUrl(url)) {
      toast.error("Paste the full Google review link (it starts with https://)");
      return;
    }
    setBusy(true);
    try {
      const { error } = await db
        .from("crm_company_branding")
        .upsert(
          { company_id: job.company_id, google_review_url: url },
          { onConflict: "company_id" },
        );
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["company-review-link", job.company_id] });
      setLinkDraft("");
      setEditingLink(false);
      toast.success("Google review link saved");
    } catch {
      toast.error("Could not save the review link");
    } finally {
      setBusy(false);
    }
  }

  async function markSent() {
    setBusy(true);
    try {
      const { error } = await db
        .from("roof_jobs")
        .update({ review_requested_at: new Date().toISOString() })
        .eq("id", job.id);
      if (error) throw error;
      // The customer activity feed is the human audit trail; the job
      // stamp above is the record, so a feed hiccup never un-sends it.
      if (lead?.id) {
        try {
          await db.from("crm_activity").insert({
            lead_id: lead.id,
            company_id: job.company_id,
            kind: REVIEW_REQUEST_ACTIVITY_KIND,
            body: reviewRequestActivityBody(job.title, channel ?? "a message"),
          });
        } catch {
          // Best-effort only — see above.
        }
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["roof-jobs"] }),
        qc.invalidateQueries({ queryKey: ["crm-activity"] }),
      ]);
      toast.success("Review request marked as sent");
    } catch {
      toast.error("Could not record the review request");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="border-t border-border pt-5" aria-label="Google review request">
      <h3 className="mb-3 flex items-center gap-2 font-bold">
        <Star className="size-4" /> Google review request
      </h3>
      {editingLink ? (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            Replace the saved Google review link — every finished job&apos;s request will use the
            new one.
          </p>
          <ReviewLinkForm
            draft={linkDraft}
            busy={busy}
            onDraft={setLinkDraft}
            onSave={() => void saveLink()}
            onCancel={() => setEditingLink(false)}
          />
        </div>
      ) : state === "sent" ? (
        <div className="grid gap-2">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Check className="size-4 text-primary" />
            Review requested on{" "}
            {new Date(stamped.review_requested_at as string).toLocaleDateString()} — one ask is
            enough, so there is nothing more to send for this job.
          </p>
          {roles.includes("admin") && (
            <EditReviewLinkButton
              onEdit={() => {
                setLinkDraft(reviewUrl);
                setEditingLink(true);
              }}
            />
          )}
        </div>
      ) : link.isLoading ? (
        <p className="text-sm text-muted-foreground">Preparing the request…</p>
      ) : state === "needs_link" ? (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            This job is finished — the best moment to ask for a Google review. Paste your Google
            review link once and every finished job will have its request ready to send.
          </p>
          {roles.includes("admin") ? (
            <ReviewLinkForm
              draft={linkDraft}
              busy={busy}
              onDraft={setLinkDraft}
              onSave={() => void saveLink()}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              The owner has not added the company&apos;s Google review link yet.
            </p>
          )}
        </div>
      ) : (
        <div className="grid gap-3">
          <ReadyRequest
            job={job}
            lead={lead}
            reviewUrl={reviewUrl}
            busy={busy}
            onChannel={setChannel}
            onMarkSent={() => void markSent()}
          />
          {roles.includes("admin") && (
            <EditReviewLinkButton
              onEdit={() => {
                setLinkDraft(reviewUrl);
                setEditingLink(true);
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}

function ReadyRequest({
  job,
  lead,
  reviewUrl,
  busy,
  onChannel,
  onMarkSent,
}: {
  job: Job;
  lead: Lead | undefined;
  reviewUrl: string;
  busy: boolean;
  onChannel: (label: string) => void;
  onMarkSent: () => void;
}) {
  const company = useQuery(companyIdentityQuery(job.company_id));
  const message = buildReviewRequestMessage({
    customerName: lead?.name,
    work: plainWorkDescription(job.title, lead?.service),
    reviewUrl,
    ...(company.data?.name ? { companyName: company.data.name } : {}),
    ...(company.data?.phone ? { companyPhone: company.data.phone } : {}),
  });
  const hasPhone = Boolean(lead?.phone?.trim());
  const hasEmail = Boolean(lead?.email?.trim());
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        The job just finished — this is the moment the homeowner is happiest. The request is ready;
        one tap opens it in your own app, addressed and written:
      </p>
      <blockquote className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">
        {message.body}
      </blockquote>
      <div className="flex flex-wrap gap-2">
        {hasPhone && (
          <Button size="sm" variant="outline" asChild onClick={() => onChannel("text message")}>
            <a href={reviewSmsHref(lead?.phone, message.body)}>
              <MessageSquareText /> Text message
            </a>
          </Button>
        )}
        {hasPhone && (
          <Button size="sm" variant="outline" asChild onClick={() => onChannel("WhatsApp")}>
            <a
              href={reviewWhatsAppHref(lead?.phone, message.body)}
              target="_blank"
              rel="noopener noreferrer"
            >
              WhatsApp
            </a>
          </Button>
        )}
        {hasEmail && (
          <Button size="sm" variant="outline" asChild onClick={() => onChannel("email")}>
            <a href={reviewMailtoHref(lead?.email, message)}>
              <Mail /> Email draft
            </a>
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(message.body);
              onChannel("a copied message");
              toast.success("Message copied — paste it anywhere");
            } catch {
              toast.error("Could not copy the message");
            }
          }}
        >
          <Copy /> Copy message
        </Button>
      </div>
      {!hasPhone && !hasEmail && (
        <p className="text-sm text-destructive">
          This customer has no phone or email on file — add one to send the request.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={onMarkSent}>
          <Check /> Mark as sent
        </Button>
        <p className="text-xs text-muted-foreground">
          Mark it once you have sent it — the job then shows the date instead of asking again.
        </p>
      </div>
    </div>
  );
}

/** The paste-and-save form for the company's Google review link, shared
 * by the first-time setup and the replace-an-existing-link edit. */
function ReviewLinkForm({
  draft,
  busy,
  onDraft,
  onSave,
  onCancel,
}: {
  draft: string;
  busy: boolean;
  onDraft: (value: string) => void;
  onSave: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Input
        aria-label="Google review link"
        placeholder="https://g.page/r/…"
        value={draft}
        onChange={(e) => onDraft(e.target.value)}
        className="min-w-56 flex-1"
      />
      <Button type="button" size="sm" disabled={busy || !draft.trim()} onClick={onSave}>
        Save link
      </Button>
      {onCancel && (
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      )}
    </div>
  );
}

/** A saved review link must stay correctable: a wrong paste (or a
 * changed Google link) otherwise sends every future review request to
 * the wrong page with no in-app way to fix it. */
function EditReviewLinkButton({ onEdit }: { onEdit: () => void }) {
  return (
    <button
      type="button"
      onClick={onEdit}
      className="justify-self-start text-xs text-muted-foreground underline underline-offset-2"
    >
      Edit the saved Google review link
    </button>
  );
}
