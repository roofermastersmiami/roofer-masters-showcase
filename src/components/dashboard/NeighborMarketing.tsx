import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, Mail, Printer, Users } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  buildNeighborMessage,
  cityOfAddress,
  selectNeighborRecipients,
  streetLabelOfAddress,
} from "@/lib/neighbor-marketing";
import {
  approveNeighborCampaign,
  createNeighborCampaign,
  sendNeighborCampaign,
} from "@/lib/neighbor-marketing.functions";
import { customersQuery, propertiesQuery } from "./foundation-data";
import type { Job } from "./operations-data";
import type { Lead } from "./data";

// crm_neighbor_campaigns arrives with migration 0111; the generated
// Supabase types pick it up when the migration is applied and types
// are regenerated. Until then this read goes through the same
// scoped untyped handle the review request uses for its 0094 table.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

type CampaignRow = {
  id: string;
  company_id: string;
  job_id: string;
  street: string;
  city: string;
  subject: string;
  body: string;
  recipient_count: number;
  status: "draft" | "approved" | "completed";
  approved_at: string | null;
};

const campaignQuery = (jobId: string) => ({
  queryKey: ["neighbor-campaign", jobId] as const,
  queryFn: async (): Promise<CampaignRow | null> => {
    const { data, error } = await db
      .from("crm_neighbor_campaigns")
      .select("*")
      .eq("job_id", jobId)
      .maybeSingle();
    if (error) throw error;
    return (data as CampaignRow | null) ?? null;
  },
});

const companyNameQuery = (companyId: string) => ({
  queryKey: ["company-name", companyId] as const,
  queryFn: async (): Promise<string> => {
    const { data, error } = await supabase
      .from("crm_companies")
      .select("name")
      .eq("id", companyId)
      .maybeSingle();
    if (error) throw error;
    return data?.name ?? "";
  },
});

/**
 * Neighbor Marketing for a finished job (options program item 4,
 * migration 0111). Renders only on a completed job: the owner sees
 * the same-street neighbors the CRM already has records of (past
 * customers + leads on the job's street with an email on file),
 * the exact message, and approves explicitly before anything can
 * send — nothing auto-sends, ever. The send runs behind the server
 * SMTP gate: with email not configured (today's live state) every
 * attempt is recorded as not sent and the panel says exactly that.
 * The printable flyer needs no email and always works.
 */
export function NeighborMarketing({ job, leads }: { job: Job; leads: Lead[] }) {
  const qc = useQueryClient();
  const lead = leads.find((l) => l.id === job.lead_id);
  const customers = useQuery({ ...customersQuery, enabled: job.status === "completed" });
  const properties = useQuery({ ...propertiesQuery, enabled: job.status === "completed" });
  const campaign = useQuery({ ...campaignQuery(job.id), enabled: job.status === "completed" });
  const companyName = useQuery({
    ...companyNameQuery(job.company_id),
    enabled: job.status === "completed",
  });
  const createCampaign = useServerFn(createNeighborCampaign);
  const approveCampaign = useServerFn(approveNeighborCampaign);
  const sendCampaign = useServerFn(sendNeighborCampaign);
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState<string | null>(null);

  if (job.status !== "completed") return null;
  const jobAddress = lead?.address ?? "";
  if (!jobAddress.trim()) return null;

  const street = streetLabelOfAddress(jobAddress);
  const city = cityOfAddress(jobAddress);
  const { recipients, noEmail } = selectNeighborRecipients({
    companyId: job.company_id,
    jobAddress,
    jobLeadId: job.lead_id,
    customers: customers.data ?? [],
    properties: properties.data ?? [],
    leads,
  });
  const row = campaign.data ?? null;
  const preview = (() => {
    try {
      return buildNeighborMessage({
        streetLabel: street,
        city,
        ...(companyName.data ? { companyName: companyName.data } : {}),
      });
    } catch {
      return null;
    }
  })();

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ["neighbor-campaign", job.id] });
  }

  async function onCreate() {
    setBusy(true);
    try {
      await createCampaign({ data: { job_id: job.id } });
      await refresh();
      toast.success(
        "Campaign drafted — review it and approve when you're ready. Nothing has been sent.",
      );
    } catch {
      toast.error("Could not draft the campaign");
    } finally {
      setBusy(false);
    }
  }

  async function onApprove() {
    if (!row) return;
    setBusy(true);
    try {
      await approveCampaign({ data: { campaign_id: row.id } });
      await refresh();
      toast.success("Campaign approved — it can now be sent when you tap Send.");
    } catch {
      toast.error("Could not approve the campaign");
    } finally {
      setBusy(false);
    }
  }

  async function onSend() {
    if (!row) return;
    setBusy(true);
    try {
      const result = await sendCampaign({ data: { campaign_id: row.id } });
      await refresh();
      if (!result.smtpConfigured) {
        setLastResult(
          `Email isn't set up on the server yet — ${result.skipped} campaign email${result.skipped === 1 ? " was" : "s were"} recorded as not sent. Nothing was delivered; the campaign stays approved so you can send it once email is switched on.`,
        );
        toast.warning("Campaign recorded as not sent — email isn't set up on the server yet.");
      } else if (result.sent > 0) {
        setLastResult(
          `${result.sent} neighbor email${result.sent === 1 ? "" : "s"} sent${result.failed ? `, ${result.failed} failed` : ""}.`,
        );
        toast.success("Neighbor campaign sent");
      } else if (result.failed > 0) {
        setLastResult(`${result.failed} email${result.failed === 1 ? "" : "s"} could not be sent.`);
        toast.error("The campaign emails could not be sent");
      } else {
        setLastResult("No neighbors with an email address were left to send to.");
      }
    } catch {
      toast.error("Could not run the campaign");
    } finally {
      setBusy(false);
    }
  }

  async function onFlyer() {
    setBusy(true);
    try {
      const { neighborFlyerPdf } = await import("@/lib/neighbor-flyer-pdf");
      const bytes = await neighborFlyerPdf({
        streetLabel: street,
        city,
        ...(companyName.data ? { companyName: companyName.data } : {}),
      });
      const blob = new Blob([bytes as BlobPart], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `neighbor-flyer-${street.replace(/\s+/g, "-").toLowerCase() || "street"}.pdf`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("Flyer downloaded — print it and hand it out on the street.");
    } catch {
      toast.error("Could not build the flyer");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="border-t border-border pt-5" aria-label="Neighbor marketing">
      <h3 className="mb-3 flex items-center gap-2 font-bold">
        <Users className="size-4" /> Neighbor marketing — {street || "this street"}
      </h3>
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">
          This job just finished — the best moment to meet the street. The CRM found{" "}
          {recipients.length} neighbor{recipients.length === 1 ? "" : "s"} on{" "}
          {street || "this street"} already in your records (past customers and leads) with an email
          on file
          {noEmail.length > 0
            ? `, plus ${noEmail.length} more on the street with no email — the flyer below covers them`
            : ""}
          . Nothing sends until you approve the campaign.
        </p>

        {recipients.length > 0 && (
          <ul className="divide-y divide-border border-y border-border">
            {recipients.slice(0, 10).map((r) => (
              <li
                key={`${r.kind}-${r.customerId ?? r.leadId}`}
                className="flex flex-wrap gap-x-3 py-1.5 text-sm"
              >
                <span className="font-semibold">{r.name}</span>
                <span className="text-muted-foreground">
                  {r.kind === "customer" ? "Past customer" : "Lead"} · {r.address}
                </span>
              </li>
            ))}
          </ul>
        )}
        {recipients.length > 10 && (
          <p className="text-xs text-muted-foreground">
            …and {recipients.length - 10} more (the full list is derived again on the server when
            the campaign runs).
          </p>
        )}

        {row ? (
          <blockquote className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">
            {row.body}
          </blockquote>
        ) : preview ? (
          <blockquote className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">
            {preview.body}
          </blockquote>
        ) : null}

        {lastResult && <p className="text-sm text-muted-foreground">{lastResult}</p>}

        <div className="flex flex-wrap gap-2">
          {!row && (
            <Button
              type="button"
              size="sm"
              disabled={busy || recipients.length === 0}
              onClick={() => void onCreate()}
            >
              <Mail /> Draft the campaign ({recipients.length})
            </Button>
          )}
          {row?.status === "draft" && (
            <Button type="button" size="sm" disabled={busy} onClick={() => void onApprove()}>
              <Check /> Approve campaign
            </Button>
          )}
          {row?.status === "approved" && (
            <Button type="button" size="sm" disabled={busy} onClick={() => void onSend()}>
              <Mail /> Send to {row.recipient_count} neighbor{row.recipient_count === 1 ? "" : "s"}
            </Button>
          )}
          {row?.status === "completed" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Check className="size-4 text-primary" /> Campaign sent — the neighbors on{" "}
              {row.street} have heard from you.
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void onFlyer()}
          >
            <Printer /> Print the street flyer (PDF)
          </Button>
        </div>
        {row?.status === "draft" && (
          <p className="text-xs text-muted-foreground">
            Draft only — approving is the step that makes this campaign sendable. Nothing has been
            sent.
          </p>
        )}
        {row?.status === "approved" && (
          <p className="text-xs text-muted-foreground">
            Approved by you — sending is still a separate tap, and if the server email isn&apos;t
            set up the attempts are recorded as not sent rather than claimed delivered.
          </p>
        )}
      </div>
    </section>
  );
}
