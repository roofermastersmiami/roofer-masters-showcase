import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { companyIdentityForJobQuery } from "@/lib/company-identity";
import { Package, Save, Printer, Mail, FileUp, FileDown, Plus, Trash2 } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { extractRoofReport } from "@/lib/roof-report.functions";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ROOF_TYPES } from "@/lib/instant-estimate-schema";
import {
  materialOrder,
  effectiveMaterialWastePct,
  materialOrderWarnings,
  resolveMaterialOrderSource,
  type MaterialOrderSource,
  escapeMaterialOrderHtml,
  reportSchema,
  type RoofReport,
  type MaterialLine,
} from "@/lib/material-order";
import { Field, Choice } from "./CrmControls";
const fields: [keyof RoofReport, string][] = [
  ["area_sqft", "Roof area (sq ft)"],
  ["waste_pct", "Waste %"],
  ["ridge_lf", "Ridges (ft)"],
  ["hips_lf", "Hips (ft)"],
  ["valleys_lf", "Valleys (ft)"],
  ["eaves_lf", "Eaves (ft)"],
  ["rakes_lf", "Rakes (ft)"],
  ["pipes", "Pipes / vents"],
  ["panel_width_in", "Metal panel width (in)"],
  ["dominant_pitch", "Dominant roof pitch (rise per 12 in)"],
];
export function MaterialOrder({
  jobId,
  title,
  saved,
}: {
  jobId: string;
  title: string;
  saved: Json | null;
}) {
  const qc = useQueryClient();
  // The order text footer carries the JOB'S company's own identity
  // (white-label sweep), from its records.
  const company = useQuery(companyIdentityForJobQuery(jobId));
  const init = reportSchema.safeParse((saved as { report?: unknown } | null)?.report);
  const [r, setR] = useState<RoofReport>(
    init.success
      ? init.data
      : {
          roof_type: "Shingle Roof",
          area_sqft: 0,
          waste_pct: undefined,
          ridge_lf: 0,
          hips_lf: 0,
          valleys_lf: 0,
          eaves_lf: 0,
          rakes_lf: 0,
          panel_width_in: 16,
          pipes: 0,
          dominant_pitch: 0,
          flat_installation_method: "torch",
        },
  );
  const initialSource = resolveMaterialOrderSource(saved);
  const [source, setSource] = useState<MaterialOrderSource>(initialSource.source);
  const [drawingId, setDrawingId] = useState<string | undefined>(initialSource.drawingId);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [aiNote, setAiNote] = useState("");
  const extract = useServerFn(extractRoofReport);
  async function readReport(file: File) {
    const types = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
    const mime = types.find((t) => t === file.type);
    if (!mime || file.size > 10 * 1024 * 1024) {
      toast.error("Upload a PDF, JPG, PNG or WebP under 10 MB");
      return;
    }
    setReading(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      const res = await extract({ data: { filename: file.name, mime, base64: btoa(bin) } });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const x = res.report;
      const next = { ...r };
      if (x.roof_type) next.roof_type = x.roof_type;
      (
        [
          "area_sqft",
          "waste_pct",
          "ridge_lf",
          "hips_lf",
          "valleys_lf",
          "eaves_lf",
          "rakes_lf",
          "pipes",
        ] as const
      ).forEach((k) => {
        const v = x[k];
        if (v !== null) next[k] = Math.round(v * 10) / 10;
      });
      setR(next);
      setSource("uploaded_report");
      setDrawingId(undefined);
      setAiNote([x.pitch ? `Pitch: ${x.pitch}` : "", x.notes].filter(Boolean).join(" — "));
      toast.success("Measurements filled in — please double-check them");
    } catch {
      toast.error("Could not read the report");
    } finally {
      setReading(false);
    }
  }
  const valid = reportSchema.safeParse(r);
  const { lines, takeoffError } = useMemo(() => {
    if (!valid.success) return { lines: [] as MaterialLine[], takeoffError: "" };
    try {
      return { lines: materialOrder(valid.data), takeoffError: "" };
    } catch (error) {
      return {
        lines: [] as MaterialLine[],
        takeoffError:
          error instanceof Error ? error.message : "Complete the required material inputs.",
      };
    }
  }, [valid.success, r]);
  const warnings = valid.success ? materialOrderWarnings(valid.data) : [];
  // effectiveMaterialWastePct parses the report and throws on incomplete
  // input; a job with no saved material order starts from the blank default
  // report (area 0), so the summary text must only call it with a valid
  // report — calling it with the raw state crashed the job detail dialog.
  const wastePct = valid.success ? effectiveMaterialWastePct(valid.data) : 0;
  const sourceLabel = resolveMaterialOrderSource({
    source,
    ...(source === "drawing" && drawingId ? { drawing_id: drawingId } : {}),
  }).label;
  const text = `Material order – ${title}
Source: ${sourceLabel}
${r.roof_type}, ${r.area_sqft} sq ft (+${wastePct}% waste)
${warnings.length ? `\nREVIEW REQUIRED:\n${warnings.map((warning) => `- ${warning}`).join("\n")}\n` : ""}
${lines.map((l) => `- ${l.item}: ${l.qty} ${l.unit}${l.notes ? `\n  ${l.notes}` : ""}`).join("\n")}${company.data?.name ? `\n\n${company.data.phone ? `${company.data.name} · ${company.data.phone}` : company.data.name}` : ""}`;
  async function save() {
    if (!valid.success) return;
    setBusy(true);
    const { error } = await supabase
      .from("roof_jobs")
      .update({
        material_order: {
          report: valid.data,
          lines,
          source,
          ...(source === "drawing" && drawingId ? { drawing_id: drawingId } : {}),
          updated_at: new Date().toISOString(),
        } as unknown as Json,
      })
      .eq("id", jobId);
    setBusy(false);
    if (error) toast.error("Could not save order");
    else {
      toast.success("Material order saved");
      await qc.invalidateQueries({ queryKey: ["roof-jobs"] });
    }
  }
  async function downloadTakeoffPdf() {
    if (!valid.success || !lines.length || takeoffError) {
      toast.error(
        takeoffError || "Complete the required measurements before generating the takeoff PDF",
      );
      return;
    }
    try {
      const [{ materialTakeoffPdf }, { downloadPdf }] = await Promise.all([
        import("@/lib/material-order-pdf"),
        import("./proposal-data"),
      ]);
      const bytes = await materialTakeoffPdf({
        title,
        source: sourceLabel,
        report: valid.data,
        lines,
        warnings,
      });
      downloadPdf(bytes, `Material Takeoff - ${title}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not generate material takeoff PDF",
      );
    }
  }
  function print() {
    const w = window.open("", "_blank");
    if (!w) {
      toast.error(
        "Your browser blocked the print window — allow popups for this site and try again.",
      );
      return;
    }
    w.document.write(
      `<pre style="font:14px sans-serif;white-space:pre-wrap">${escapeMaterialOrderHtml(text)}</pre>`,
    );
    w.document.close();
    w.print();
  }
  return (
    <section className="border-t border-border pt-5">
      <h3 className="mb-1 flex items-center gap-2 font-bold">
        <Package className="size-5 text-primary" /> Material order
      </h3>
      <p className="mb-4 text-sm text-muted-foreground">
        Enter the roof size and measurements from the roof report — materials are calculated
        automatically.
      </p>
      <p
        className="mb-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
        role="status"
      >
        Estimate source: <strong>{sourceLabel}</strong>
        {source === "drawing" ? " · Review drawing revision before ordering." : ""}
      </p>
      <div className="mb-4 rounded-md border border-dashed border-border p-4">
        <Button asChild variant="secondary" disabled={reading}>
          <label className="cursor-pointer">
            <FileUp /> {reading ? "Reading report…" : "Upload roof report (AI)"}
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              className="sr-only"
              disabled={reading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void readReport(f);
                e.target.value = "";
              }}
            />
          </label>
        </Button>
        <p className="mt-2 text-xs text-muted-foreground">
          PDF or photo of an EagleView, Hover or similar report. AI fills in area, edges, valleys
          and pipes.
        </p>
        {aiNote && <p className="mt-2 text-sm">{aiNote}</p>}
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Choice
          label="Roof type"
          value={r.roof_type}
          onChange={(v) => {
            setR({ ...r, roof_type: v as RoofReport["roof_type"] });
            setSource("manual");
            setDrawingId(undefined);
          }}
          options={ROOF_TYPES.map((t) => ({ value: t, label: t }))}
        />
        {r.roof_type === "Flat Roof" && (
          <Choice
            label="Modified bitumen application"
            value={r.flat_installation_method ?? "torch"}
            onChange={(v) => {
              setR({ ...r, flat_installation_method: v as "torch" | "peel_and_stick" });
              setSource("manual");
              setDrawingId(undefined);
            }}
            options={[
              { value: "torch", label: "Torch-applied" },
              { value: "peel_and_stick", label: "Peel-and-stick" },
            ]}
          />
        )}
        {fields
          .filter(([k]) => k !== "panel_width_in" || r.roof_type === "Metal Roof")
          .map(([k, label]) => (
            <Field key={k} label={label}>
              <Input
                type="number"
                min={0}
                inputMode="decimal"
                value={(r[k] as number | undefined) ?? (k === "panel_width_in" ? 16 : 0)}
                onChange={(e) => {
                  setR({ ...r, [k]: Number(e.target.value) || 0 });
                  setSource("manual");
                  setDrawingId(undefined);
                }}
              />
            </Field>
          ))}
      </div>
      {r.roof_type === "Metal Roof" && (
        <div className="mt-4 space-y-4 rounded-md border border-border p-3">
          <div>
            <h4 className="font-semibold">Measured metal roof planes</h4>
            <p className="text-xs text-muted-foreground">
              Enter each plane's measured eave length and eave-to-ridge panel run. Do not use the
              combined roof perimeter as a substitute.
            </p>
          </div>
          {(r.metal_plane_runs ?? []).map((plane, index) => (
            <div key={index} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <Field label={`Plane ${index + 1} eave length (ft)`}>
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={plane.eaveLengthFt}
                  onChange={(event) => {
                    const next = [...(r.metal_plane_runs ?? [])];
                    next[index] = { ...plane, eaveLengthFt: Number(event.target.value) };
                    setR({ ...r, metal_plane_runs: next });
                    setSource("manual");
                  }}
                />
              </Field>
              <Field label="Panel run eave to ridge (ft)">
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={plane.panelRunFt}
                  onChange={(event) => {
                    const next = [...(r.metal_plane_runs ?? [])];
                    next[index] = { ...plane, panelRunFt: Number(event.target.value) };
                    setR({ ...r, metal_plane_runs: next });
                    setSource("manual");
                  }}
                />
              </Field>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="mt-6"
                aria-label={`Remove plane ${index + 1}`}
                onClick={() =>
                  setR({
                    ...r,
                    metal_plane_runs: (r.metal_plane_runs ?? []).filter((_, i) => i !== index),
                  })
                }
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setR({
                ...r,
                metal_plane_runs: [
                  ...(r.metal_plane_runs ?? []),
                  { eaveLengthFt: 0, panelRunFt: 0 },
                ],
              })
            }
          >
            <Plus className="size-4" /> Add roof plane
          </Button>
          <h4 className="font-semibold">Selected product specifications</h4>
          <p className="text-xs text-muted-foreground">
            Use the net coverage and packaging values from the exact manufacturer's product data and
            fastening schedule.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(
              [
                ["panelCoverageIn", "Net panel coverage (in)"],
                ["underlaymentCoverageSqFtPerRoll", "Underlayment coverage per roll (sq ft)"],
                ["fastenersPerPanel", "Fasteners per panel"],
                ["fastenersPerBox", "Fasteners per box"],
                ["trimStickLengthFt", "Trim stock length (ft)"],
              ] as const
            ).map(([key, label]) => (
              <Field key={key} label={label}>
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={r.metal_config?.[key] ?? ""}
                  onChange={(event) =>
                    setR({
                      ...r,
                      metal_config: {
                        panelCoverageIn: r.metal_config?.panelCoverageIn ?? 0,
                        underlaymentCoverageSqFtPerRoll:
                          r.metal_config?.underlaymentCoverageSqFtPerRoll ?? 0,
                        fastenersPerPanel: r.metal_config?.fastenersPerPanel ?? 0,
                        fastenersPerBox: r.metal_config?.fastenersPerBox ?? 0,
                        trimStickLengthFt: r.metal_config?.trimStickLengthFt ?? 0,
                        [key]: Number(event.target.value),
                      },
                    })
                  }
                />
              </Field>
            ))}
          </div>
        </div>
      )}
      {takeoffError && (
        <p
          role="alert"
          className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
        >
          {takeoffError}
        </p>
      )}
      {warnings.length > 0 && (
        <div
          role="note"
          className="mt-4 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
        >
          <p className="mb-1 font-semibold">Metal panel takeoff — review required</p>
          <ul className="list-disc space-y-1 pl-5">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      {lines.length ? (
        <table className="mt-4 w-full text-sm">
          <tbody>
            {lines.map((l) => (
              <tr key={l.item} className="border-b border-border">
                <td className="py-2">
                  <div>{l.item}</div>
                  {l.notes && <p className="mt-1 text-xs text-muted-foreground">{l.notes}</p>}
                </td>
                <td className="py-2 text-right font-semibold">
                  {l.qty} {l.unit}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">
          {takeoffError || "Enter the roof area to build the order."}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => void save()} disabled={busy || !lines.length}>
          <Save /> Save order
        </Button>
        <Button variant="outline" onClick={print} disabled={!lines.length}>
          <Printer /> Print
        </Button>
        <Button
          variant="outline"
          onClick={() => void downloadTakeoffPdf()}
          disabled={!valid.success || !lines.length || !!takeoffError}
        >
          <FileDown /> Takeoff PDF
        </Button>
        {/* A disabled Button with asChild does not disable the anchor
            inside it, so with no order lines the mailto stayed live and
            composed an empty order. Render a truly disabled button
            until there is something to send. */}
        {lines.length ? (
          <Button variant="outline" asChild>
            <a
              href={`mailto:?subject=${encodeURIComponent(`Material order – ${title}`)}&body=${encodeURIComponent(text)}`}
            >
              <Mail /> Email to supplier
            </a>
          </Button>
        ) : (
          <Button variant="outline" disabled>
            <Mail /> Email to supplier
          </Button>
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Quantities are estimates — confirm with your supplier before ordering.
      </p>
    </section>
  );
}
