import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { downloadMyData, getDataExportStatus } from "@/lib/data-export.functions";

/**
 * "Your data is never locked away from you" (CRM improvement #2).
 * Every night the CRM exports the whole company's records —
 * customers, leads, jobs, reports — into one zip the owner can
 * download here. The nightly copy also stays in the platform, but
 * this button is the point: no platform problem can lock the owner
 * out of their own business records.
 */
export function DataExportCard() {
  const statusFn = useServerFn(getDataExportStatus);
  const downloadFn = useServerFn(downloadMyData);
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["data-export-status"], queryFn: () => statusFn() });
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
      const result = await downloadFn();
      window.open(result.url, "_blank", "noopener");
      toast.success(
        result.created ? "Your data export is downloading" : "Your latest export is downloading",
      );
      await qc.invalidateQueries({ queryKey: ["data-export-status"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not prepare your export");
    } finally {
      setBusy(false);
    }
  }

  const last = status.data?.lastExportAt;
  const totalRows = status.data?.rowCounts
    ? Object.values(status.data.rowCounts).reduce((sum, n) => sum + n, 0)
    : null;
  return (
    <div className="mt-10 border-t border-border pt-8">
      <h2 className="text-lg font-semibold">Your data</h2>
      <p className="mb-4 mt-1 max-w-2xl text-sm text-muted-foreground">
        Your data is never locked away from you. Every night the CRM exports your whole company —
        customers, leads, jobs, measurement reports, proposals, invoices and permits — into one
        file. Download a copy whenever you like and keep it somewhere that's yours.
      </p>
      {status.isPending ? (
        <p className="text-sm text-muted-foreground">Checking your latest export…</p>
      ) : status.error ? (
        <p role="alert" className="text-sm text-destructive">
          Export status could not be loaded.
        </p>
      ) : (
        <p className="mb-4 text-sm text-muted-foreground">
          {last
            ? `Last export: ${new Date(last).toLocaleString()}${totalRows !== null ? ` — ${totalRows} records` : ""}.`
            : "No export has run yet — the first download builds one now."}
        </p>
      )}
      <Button onClick={() => void download()} disabled={busy}>
        {busy ? "Preparing your export…" : "Download my data"}
      </Button>
    </div>
  );
}
