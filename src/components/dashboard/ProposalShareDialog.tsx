import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Copy, Link2, Mail, ExternalLink, Ban, Loader2, BadgeCheck } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  createProposalShare,
  getProposalSigningActivity,
  revokeProposalShare,
  type SigningActivityShare,
} from "@/lib/proposals.functions";
import { shareIsActive } from "@/lib/proposal-schema";
import { shareSigningState, type ProposalOption } from "@/lib/proposal-signing";
import { Input } from "@/components/ui/input";
import { Eye, FileSignature } from "lucide-react";
import { proposalSharesQuery, type Proposal } from "./proposal-data";
import type { Lead } from "./data";
import { companyIdentityQuery } from "@/lib/company-identity";

export function ProposalShareDialog({
  proposal,
  customer,
  onClose,
}: {
  proposal: Proposal;
  customer: Lead | undefined;
  onClose: () => void;
}) {
  const { data: shares = [], isLoading, error } = useQuery(proposalSharesQuery(proposal.id));
  // The share email carries the PROPOSAL'S company's own identity
  // (white-label sweep): its name and phone, from its records.
  const company = useQuery(companyIdentityQuery(proposal.company_id));
  const companyName = company.data?.name ?? "";
  const companyPhone = company.data?.phone ?? null;
  const activityFn = useServerFn(getProposalSigningActivity);
  const { data: activity } = useQuery({
    queryKey: ["proposal-signing-activity", proposal.id],
    queryFn: async (): Promise<{ status: string; shares: SigningActivityShare[] }> =>
      activityFn({ data: { proposalId: proposal.id } }),
  });
  const activityByShare = new Map(
    (activity?.shares ?? []).map((share) => [share.id, share] as const),
  );
  const [optionRows, setOptionRows] = useState<Array<{ name: string; total: string }>>([]);
  const qc = useQueryClient();
  const create = useServerFn(createProposalShare);
  const revoke = useServerFn(revokeProposalShare);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["proposal-shares", proposal.id] });
    await qc.invalidateQueries({ queryKey: ["proposal-signing-activity", proposal.id] });
  };
  async function createLink() {
    setBusy(true);
    try {
      const options: ProposalOption[] = optionRows
        .filter((row) => row.name.trim())
        .map((row, index) => ({
          id: `option-${index + 1}`,
          name: row.name.trim().slice(0, 120),
          description: "",
          total_cents: Math.max(0, Math.round((Number(row.total) || 0) * 100)),
        }));
      await create({ data: { proposalId: proposal.id, options } });
      await refresh();
      toast.success("Sharing link created");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create link");
    } finally {
      setBusy(false);
    }
  }
  async function revokeLink(id: string) {
    setBusy(true);
    try {
      await revoke({ data: { id } });
      await refresh();
      toast.success("Link revoked");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not revoke link");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Share proposal</DialogTitle>
          <DialogDescription>
            {proposal.title}
            {customer ? ` · ${customer.name}` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <p className="text-sm font-semibold">Option tiers (optional)</p>
          <p className="text-xs text-muted-foreground">
            Add tiers — for example Shingle and Metal — and the customer picks one before signing.
            Leave empty for a single-option proposal: the customer just views and signs.
          </p>
          {optionRows.map((row, index) => (
            <div key={index} className="flex gap-2">
              <Input
                value={row.name}
                onChange={(e) =>
                  setOptionRows((rows) =>
                    rows.map((r, i) => (i === index ? { ...r, name: e.target.value } : r)),
                  )
                }
                placeholder="Option name (e.g. Metal roof)"
                maxLength={120}
              />
              <Input
                value={row.total}
                onChange={(e) =>
                  setOptionRows((rows) =>
                    rows.map((r, i) => (i === index ? { ...r, total: e.target.value } : r)),
                  )
                }
                placeholder="Total $"
                inputMode="decimal"
                className="w-32"
              />
            </div>
          ))}
          {optionRows.length < 6 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setOptionRows((rows) => [...rows, { name: "", total: "" }])}
            >
              Add option
            </Button>
          )}
        </div>
        <Button
          onClick={() => {
            void createLink();
          }}
          disabled={busy}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Link2 />} Create sharing link
        </Button>
        <p className="text-xs text-muted-foreground">
          Anyone with a link can view its PDF until it expires or you revoke it. Links expire after
          30 days.
        </p>
        {isLoading && <p className="text-sm text-muted-foreground">Loading links…</p>}
        {error && <p className="text-sm text-destructive">Could not load sharing links.</p>}
        <div className="grid gap-4">
          {shares.map((share) => {
            const url = `${window.location.origin}/proposal/${share.token}`;
            const active = shareIsActive(share);
            const body = `Hello${customer ? ` ${customer.name}` : ""},\n\nHere is your roofing proposal from ${companyName || "your roofing company"}:\n${url}${companyPhone ? `\n\nPlease call ${companyPhone} with any questions.` : ""}`;
            return (
              <div key={share.id} className="rounded-lg border border-border p-4">
                <p className="text-xs font-semibold text-muted-foreground">
                  {share.revoked_at
                    ? "Revoked"
                    : active
                      ? `Expires ${new Date(share.expires_at).toLocaleDateString()}`
                      : "Expired"}
                </p>
                {share.signed_at && (
                  <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold text-primary">
                    <BadgeCheck className="size-4" /> Signed by {share.signed_name} on{" "}
                    {new Date(share.signed_at).toLocaleString()}
                  </p>
                )}
                {(() => {
                  const act = activityByShare.get(share.id);
                  if (!act) return null;
                  const state = shareSigningState({
                    signed_at: act.signed_at,
                    revoked_at: act.revoked_at,
                    expires_at: act.expires_at,
                    signature_voided_at: act.signature_voided_at,
                  });
                  return (
                    <div className="mt-2 grid gap-1 text-sm text-muted-foreground">
                      <p className="flex items-center gap-1.5">
                        <Eye className="size-4" />
                        {act.view_count > 0
                          ? `Opened ${act.view_count} time${act.view_count === 1 ? "" : "s"}${
                              act.last_viewed_at
                                ? ` · last ${new Date(act.last_viewed_at).toLocaleString()}`
                                : ""
                            }`
                          : "Not opened yet"}
                      </p>
                      {state === "voided" && (
                        <p className="font-medium text-destructive">
                          Signature voided — the proposal changed after signing. Send a new link for
                          a fresh signature.
                        </p>
                      )}
                      {act.signed_option_name && (
                        <p>
                          Option chosen: {act.signed_option_name}
                          {act.signed_option_total_cents !== null
                            ? ` — $${(act.signed_option_total_cents / 100).toLocaleString()}`
                            : ""}
                        </p>
                      )}
                      {act.signed_at && act.document_hash && (
                        <p className="break-all text-xs">
                          Document SHA-256: {act.document_hash}
                          {act.signature_method ? ` · signed by ${act.signature_method}` : ""}
                        </p>
                      )}
                      {act.signed_file_path && (
                        <p className="flex items-center gap-1.5 font-medium text-primary">
                          <FileSignature className="size-4" /> Signed copy saved with this
                          proposal&apos;s documents.
                        </p>
                      )}
                    </div>
                  );
                })()}
                {share.signature_data && (
                  <img
                    src={share.signature_data}
                    alt={`Signature of ${share.signed_name ?? "customer"}`}
                    className="mt-2 h-14 rounded border border-border bg-card"
                  />
                )}
                {active && (
                  <>
                    <p className="mt-2 break-all text-sm text-foreground">{url}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(url);
                            toast.success("Link copied");
                          } catch {
                            toast.error("Could not copy link; select it to copy");
                          }
                        }}
                      >
                        <Copy /> Copy link
                      </Button>
                      <Button size="sm" variant="outline" asChild>
                        <a href={url} target="_blank" rel="noopener noreferrer">
                          <ExternalLink /> View
                        </a>
                      </Button>
                      <Button size="sm" variant="outline" asChild>
                        <a
                          href={`mailto:${customer?.email ?? ""}?subject=${encodeURIComponent(proposal.title + (companyName ? ` | ${companyName}` : ""))}&body=${encodeURIComponent(body)}`}
                        >
                          <Mail /> Email draft
                        </a>
                      </Button>
                      <Button size="sm" variant="outline" asChild>
                        <a
                          target="_blank"
                          rel="noopener noreferrer"
                          href={`https://wa.me/${customer?.phone?.replace(/\D/g, "").replace(/^(\d{10})$/, "1$1") ?? ""}?text=${encodeURIComponent(body)}`}
                        >
                          WhatsApp
                        </a>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          if (confirm("Revoke this proposal link?")) void revokeLink(share.id);
                        }}
                      >
                        <Ban /> Revoke
                      </Button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
