import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { Copy, ExternalLink, Eye, Link2, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import {
  createHomeownerPortalLink,
  revokeHomeownerPortalLink,
} from "@/lib/homeowner-portal.functions";
import { homeownerPortalLinkIsActive } from "@/lib/homeowner-portal";

/**
 * Owner side of the per-job homeowner portal (migration 0109): the
 * job view shows the link state — created, copied, revoked — and the
 * view tracking (count + last viewed) recorded from the token page.
 * Delivery is copy-link by the owner, like invoice links today.
 */
export function HomeownerPortalShare({ jobId }: { jobId: string }) {
  const qc = useQueryClient();
  const create = useServerFn(createHomeownerPortalLink);
  const revoke = useServerFn(revokeHomeownerPortalLink);
  const [busy, setBusy] = useState(false);
  const key = ["homeowner-portal-links", jobId];
  const links = useQuery({
    queryKey: key,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any)
        .from("homeowner_portal_links")
        .select("id,token,expires_at,revoked_at,view_count,first_viewed_at,last_viewed_at")
        .eq("job_id", jobId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Array<{
        id: string;
        token: string;
        expires_at: string;
        revoked_at: string | null;
        view_count: number;
        first_viewed_at: string | null;
        last_viewed_at: string | null;
      }>;
    },
  });
  const active = links.data?.filter((link) => homeownerPortalLinkIsActive(link)) ?? [];
  return (
    <section className="mt-6 border-y border-border py-5">
      <h3 className="font-bold text-foreground">Homeowner portal</h3>
      <p className="mt-2 text-sm text-muted-foreground">
        One private link for this job only: progress, schedule, photos, the proposal and this job's
        invoices. Anyone with the link can view it for 90 days.
      </p>
      {links.error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          Could not load homeowner portal links.
        </p>
      )}
      {!active.length && (
        <Button
          className="mt-4 w-full"
          variant="outline"
          disabled={busy || links.isPending || !!links.error}
          onClick={async () => {
            setBusy(true);
            try {
              await create({ data: { jobId } });
              await qc.invalidateQueries({ queryKey: key });
              toast.success("Homeowner portal link created");
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Could not create portal link");
            } finally {
              setBusy(false);
            }
          }}
        >
          <Link2 /> Create homeowner portal link
        </Button>
      )}
      {active.map((link) => {
        const url = `${window.location.origin}/job-portal/${link.token}`;
        return (
          <div key={link.id} className="mt-4 border-t border-border pt-4">
            <p className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
              <Eye className="size-4" />
              {link.view_count > 0
                ? `Viewed ${link.view_count} ${link.view_count === 1 ? "time" : "times"}${link.last_viewed_at ? ` · last ${new Date(link.last_viewed_at).toLocaleDateString()}` : ""}`
                : "Not viewed yet"}{" "}
              · Expires {new Date(link.expires_at).toLocaleDateString()}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <Link
                  to="/job-portal/$token"
                  params={{ token: link.token }}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink /> Open portal
                </Link>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(url);
                    toast.success("Private link copied");
                  } catch {
                    toast.error("Could not copy link");
                  }
                }}
              >
                <Copy /> Copy link
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={async () => {
                  if (
                    !confirm(
                      "Revoke this homeowner portal link? Separately shared proposal and invoice links remain active.",
                    )
                  )
                    return;
                  setBusy(true);
                  try {
                    await revoke({ data: { id: link.id } });
                    await qc.invalidateQueries({ queryKey: key });
                    toast.success("Portal link revoked");
                  } catch {
                    toast.error("Could not revoke portal link");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <ShieldOff /> Revoke
              </Button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
