import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { ROOF_TYPES } from "@/lib/instant-estimate-schema";
import { money } from "@/lib/crm-schema";
import { proposalSchema } from "@/lib/proposal-schema";
import { generateProposalPdf } from "@/lib/proposal-pdf";
import { friendlyError } from "@/lib/zod-error";
import {
  EDGE_KINDS,
  EDGE_LABELS,
  QTY_KINDS,
  QTY_KIND_LABELS,
  fillProposalFromTemplate,
  findUnresolvedPlaceholders,
  proposalTemplateContentSchema,
  proposalTemplateSeedFor,
  resolveSeedTemplate,
  type ProposalCatalogEntry,
  type ProposalMeasurement,
  type ProposalSystem,
  type ProposalTemplateContent,
  type ProposalTemplateItem,
  type ProposalTemplateSection,
} from "@/lib/proposal-templates";
import { costCatalogQuery } from "./cost-data";
import { uploadProposalPdf } from "./proposal-data";
import { formatBomQtyRule, resolveAssemblyBom, type RoofAssemblyRow } from "@/lib/roof-assemblies";
import { assemblyCatalogQuery, roofAssembliesQuery } from "./roof-assembly-data";
import {
  deleteProposalTemplate,
  instantRatesQuery,
  proposalTemplatesQuery,
  resolveTemplateCompanyId,
  saveProposalTemplate,
  type ProposalTemplateRow,
} from "./proposal-template-data";
import type { Lead } from "./data";

const systemTabLabel = (system: string) => system.replace(/ Roof$/, "");
const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Proposal templates by roof system (migration 0074). One template per
 * system: ordered scope sections whose line items reference catalog
 * materials with quantity rules. The owner edits everything here; the
 * fill contract (fillProposalFromTemplate) turns a template + a
 * measurement into a complete proposal draft, for this screen's
 * "New proposal from template" today and for the automation later.
 */
export function ProposalTemplates({
  leads,
  onProposalCreated,
}: {
  leads: Lead[];
  onProposalCreated: () => void;
}) {
  const [activeSystem, setActiveSystem] = useState<ProposalSystem>("Metal Roof");
  const [creating, setCreating] = useState(false);
  const companyQuery = useQuery({
    queryKey: ["proposal-template-company"],
    queryFn: resolveTemplateCompanyId,
  });
  const companyId = companyQuery.data ?? null;
  const templatesQuery = useQuery(proposalTemplatesQuery(companyId));
  const catalogQuery = useQuery(costCatalogQuery);
  const ratesQuery = useQuery(instantRatesQuery);
  const templates = templatesQuery.data ?? [];
  const catalog: ProposalCatalogEntry[] = (catalogQuery.data ?? []).map((row) => ({
    id: row.id,
    system: row.system,
    item: row.item,
    unit: row.unit,
    unit_cents: row.unit_cents,
  }));
  const active = templates.find((t) => t.system === activeSystem) ?? null;
  const rate = (ratesQuery.data ?? []).find((r) => r.category === activeSystem && r.enabled);

  return (
    <section>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl">
          <h2 className="text-xl font-bold">Proposal templates by roof system</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            One ready-to-go template per roof system. Each template is scope sections plus the
            catalog materials that belong to them, with the quantity rule for each material — so a
            measured roof turns into a complete, priced proposal draft automatically. Edit any
            wording, quantity or section here; the next proposal uses your version. Bracketed text
            like [Workmanship warranty — edit] is a placeholder for you to fill in.
          </p>
        </div>
        {active && (
          <Button onClick={() => setCreating(true)}>
            <Sparkles /> New proposal from template
          </Button>
        )}
      </div>

      <Tabs
        value={activeSystem}
        onValueChange={(value) => setActiveSystem(value as ProposalSystem)}
        className="mt-6"
      >
        <TabsList aria-label="Proposal template roof system" className="h-auto flex-wrap">
          {ROOF_TYPES.map((system) => (
            <TabsTrigger key={system} value={system} className="px-4 py-1.5">
              {systemTabLabel(system)}
              <span className="ml-1.5 text-xs font-medium text-muted-foreground">
                {templates.some((t) => t.system === system) ? "ready" : "not set up"}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="mt-6">
        {companyQuery.isLoading || templatesQuery.isLoading ? (
          <p className="py-8 text-muted-foreground">Loading templates…</p>
        ) : companyQuery.data === null ? (
          <p className="py-8 text-destructive">
            Templates need a single company workspace — this account has none or several.
          </p>
        ) : templatesQuery.error ? (
          <p className="py-8 text-destructive">Could not load proposal templates.</p>
        ) : active ? (
          <TemplateEditor
            key={active.id}
            template={active}
            companyId={companyId!}
            catalog={catalog.filter((row) => row.system === activeSystem)}
          />
        ) : (
          <StarterPanel
            system={activeSystem}
            companyId={companyId!}
            catalog={catalog}
            hasCatalog={!catalogQuery.isLoading}
          />
        )}
      </div>

      {creating && active && (
        <CreateFromTemplateDialog
          template={active}
          companyId={companyId!}
          catalog={catalog}
          rate={rate ? { low_cents: rate.low_cents, high_cents: rate.high_cents } : null}
          leads={leads}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            onProposalCreated();
          }}
        />
      )}
    </section>
  );
}

function StarterPanel({
  system,
  companyId,
  catalog,
  hasCatalog,
}: {
  system: ProposalSystem;
  companyId: string;
  catalog: ProposalCatalogEntry[];
  hasCatalog: boolean;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const content = resolveSeedTemplate(proposalTemplateSeedFor(system), catalog);
      await saveProposalTemplate(companyId, system, content);
      await qc.invalidateQueries({ queryKey: ["proposal-templates"] });
      toast.success(`${system} template created — make it yours`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create the template");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border py-14 text-center">
      <FileText className="size-10 text-muted-foreground" />
      <h3 className="text-lg font-bold">No {system} proposal template yet</h3>
      <p className="max-w-md text-sm text-muted-foreground">
        Create the starter template — standard scope sections with this system's catalog materials
        and quantity rules — then edit it to match how you sell and install.
      </p>
      <Button onClick={() => void create()} disabled={busy || !hasCatalog}>
        {busy ? <Loader2 className="animate-spin" /> : <Plus />} Create starter template
      </Button>
    </div>
  );
}

function TemplateEditor({
  template,
  companyId,
  catalog,
}: {
  template: ProposalTemplateRow;
  companyId: string;
  catalog: ProposalCatalogEntry[];
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(template.name);
  const [wastePct, setWastePct] = useState(String(template.waste_pct));
  const [terms, setTerms] = useState(template.terms);
  const [assemblyId, setAssemblyId] = useState(template.assembly_id ?? "");
  const [sections, setSections] = useState<ProposalTemplateSection[]>(() =>
    structuredClone(template.sections),
  );
  const [busy, setBusy] = useState(false);
  const assembliesQuery = useQuery(roofAssembliesQuery(companyId));
  const assemblyCatalogQueryResult = useQuery(assemblyCatalogQuery);
  // An assembly belongs to one roof system — the picker offers only this
  // template's system, the same rule as the permit form's picker.
  const systemAssemblies = (assembliesQuery.data ?? []).filter(
    (assembly) => assembly.system === template.system,
  );
  const selectedAssembly: RoofAssemblyRow | null =
    systemAssemblies.find((assembly) => assembly.id === assemblyId) ?? null;
  const dirty =
    JSON.stringify({
      name,
      waste_pct: Number(wastePct),
      terms,
      sections,
      assembly_id: assemblyId,
    }) !==
    JSON.stringify({
      name: template.name,
      waste_pct: template.waste_pct,
      terms: template.terms,
      sections: template.sections,
      assembly_id: template.assembly_id ?? "",
    });

  const patchSection = (id: string, patch: Partial<ProposalTemplateSection>) =>
    setSections((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const patchItem = (sectionId: string, itemId: string, patch: Partial<ProposalTemplateItem>) =>
    setSections((prev) =>
      prev.map((s) =>
        s.id === sectionId
          ? { ...s, items: s.items.map((i) => (i.id === itemId ? { ...i, ...patch } : i)) }
          : s,
      ),
    );
  const moveSection = (index: number, delta: number) =>
    setSections((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      const [row] = next.splice(index, 1);
      if (row) next.splice(target, 0, row);
      return next;
    });

  async function save() {
    setBusy(true);
    try {
      const content = proposalTemplateContentSchema.parse({
        name,
        waste_pct: Number(wastePct),
        terms,
        sections,
      });
      await saveProposalTemplate(
        companyId,
        template.system,
        content,
        template.id,
        assemblyId || null,
      );
      await qc.invalidateQueries({ queryKey: ["proposal-templates"] });
      toast.success("Template saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the template");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (
      !confirm(
        `Delete the ${template.system} proposal template? Proposals already sent keep their own copies.`,
      )
    )
      return;
    setBusy(true);
    try {
      await deleteProposalTemplate(companyId, template.id);
      await qc.invalidateQueries({ queryKey: ["proposal-templates"] });
      toast.success("Template deleted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete the template");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="grid gap-4 md:grid-cols-[1fr_180px]">
        <div className="grid gap-2">
          <Label htmlFor="pt-name">Template name</Label>
          <Input
            id="pt-name"
            value={name}
            maxLength={160}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="pt-waste">Waste % on materials</Label>
          <Input
            id="pt-waste"
            type="number"
            min={0}
            max={50}
            step="0.5"
            value={wastePct}
            onChange={(e) => setWastePct(e.target.value)}
          />
        </div>
      </div>

      <div className="mt-6 grid gap-2">
        <Label htmlFor="pt-assembly">Roof assembly (material stack)</Label>
        <select
          id="pt-assembly"
          className={`${selectClass} max-w-xl`}
          value={assemblyId}
          onChange={(e) => setAssemblyId(e.target.value)}
        >
          <option value="">No assembly — the sections below are the material stack</option>
          {systemAssemblies.map((assembly) => (
            <option key={assembly.id} value={assembly.id}>
              {assembly.name}
            </option>
          ))}
        </select>
        {assembliesQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading assemblies…</p>
        ) : systemAssemblies.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No assemblies for this roof system yet — create them under Settings → Pricing &amp;
            materials → Roof assemblies.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Link this template to an assembly and the proposal's materials come from the assembly —
            the same stack named on the permit — so editing the assembly updates this template. The
            sections below then supply the scope wording and terms only; their own material lines
            are kept but not priced.
          </p>
        )}
        {selectedAssembly && (
          <div className="max-w-3xl rounded-md border border-border bg-muted/40 p-4">
            <p className="text-sm font-medium">
              Material stack from the assembly — read-only here.{" "}
              <a className="underline underline-offset-2" href="/dashboard/instant">
                Edit the assembly
              </a>{" "}
              under Settings → Pricing &amp; materials → Roof assemblies.
            </p>
            {selectedAssembly.description && (
              <p className="mt-1 text-sm text-muted-foreground">{selectedAssembly.description}</p>
            )}
            <ul className="mt-2 grid gap-1 text-sm">
              {resolveAssemblyBom(selectedAssembly, assemblyCatalogQueryResult.data ?? []).map(
                (line, index) => (
                  <li key={`${line.catalogId ?? "missing"}-${index}`}>
                    {line.item}
                    {line.unit ? ` (${line.unit})` : ""} — {formatBomQtyRule(line)}
                    {line.waste ? " + waste" : ""}
                    {line.note ? ` · ${line.note}` : ""}
                  </li>
                ),
              )}
            </ul>
          </div>
        )}
      </div>

      <div className="mt-6 grid gap-5">
        {sections.map((section, index) => (
          <fieldset key={section.id} className="rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-muted-foreground">{index + 1}.</span>
              <Input
                aria-label={`Section ${index + 1} title`}
                value={section.title}
                maxLength={160}
                onChange={(e) => patchSection(section.id, { title: e.target.value })}
                className="max-w-md flex-1 font-semibold"
              />
              <div className="ml-auto flex gap-1">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Move section ${section.title} up`}
                  disabled={index === 0}
                  onClick={() => moveSection(index, -1)}
                >
                  <ChevronUp className="size-4" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Move section ${section.title} down`}
                  disabled={index === sections.length - 1}
                  onClick={() => moveSection(index, 1)}
                >
                  <ChevronDown className="size-4" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove section ${section.title}`}
                  onClick={() => setSections((prev) => prev.filter((s) => s.id !== section.id))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </div>
            <Textarea
              aria-label={`Section ${section.title} wording`}
              rows={3}
              value={section.body}
              onChange={(e) => patchSection(section.id, { body: e.target.value })}
              className="mt-3"
              placeholder="Scope wording the customer reads…"
            />
            <div className="mt-4 grid gap-3">
              {section.items.map((item) => (
                <div
                  key={item.id}
                  className="grid gap-2 rounded-md border border-border/70 p-3 md:grid-cols-[1.4fr_130px_120px_90px_auto_auto]"
                >
                  <select
                    aria-label="Catalog material"
                    className={selectClass}
                    value={item.catalog_id ?? ""}
                    onChange={(e) =>
                      patchItem(section.id, item.id, { catalog_id: e.target.value || null })
                    }
                  >
                    <option value="">— choose a material —</option>
                    {catalog.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.item} ({money(row.unit_cents)}/{row.unit})
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Quantity rule"
                    className={selectClass}
                    value={item.qty_kind}
                    onChange={(e) =>
                      patchItem(section.id, item.id, {
                        qty_kind: e.target.value as ProposalTemplateItem["qty_kind"],
                      })
                    }
                  >
                    {QTY_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {QTY_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </select>
                  {item.qty_kind === "per_lf" ? (
                    <select
                      aria-label="Measured edge"
                      className={selectClass}
                      value={item.edge ?? "perimeter"}
                      onChange={(e) =>
                        patchItem(section.id, item.id, {
                          edge: e.target.value as ProposalTemplateItem["edge"],
                        })
                      }
                    >
                      {EDGE_KINDS.map((edge) => (
                        <option key={edge} value={edge}>
                          {EDGE_LABELS[edge]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="hidden md:block" />
                  )}
                  <Input
                    aria-label="Quantity factor"
                    type="number"
                    min={0}
                    step="any"
                    value={item.qty_factor}
                    onChange={(e) =>
                      patchItem(section.id, item.id, { qty_factor: Number(e.target.value) })
                    }
                  />
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      aria-label="Add waste to this material"
                      checked={item.waste}
                      onChange={(e) => patchItem(section.id, item.id, { waste: e.target.checked })}
                    />
                    Waste
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      aria-label="Alternative assembly line, not priced into proposals"
                      checked={item.optional ?? false}
                      onChange={(e) =>
                        patchItem(section.id, item.id, { optional: e.target.checked })
                      }
                    />
                    Alternative (not priced)
                  </label>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Remove material line"
                    onClick={() =>
                      patchSection(section.id, {
                        items: section.items.filter((i) => i.id !== item.id),
                      })
                    }
                  >
                    <X className="size-4" />
                  </Button>
                  <Input
                    aria-label="Material note"
                    value={item.note}
                    maxLength={300}
                    placeholder="Note (e.g. about 2 squares per roll)"
                    onChange={(e) => patchItem(section.id, item.id, { note: e.target.value })}
                    className="md:col-span-6"
                  />
                </div>
              ))}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="justify-self-start"
                onClick={() =>
                  patchSection(section.id, {
                    items: [
                      ...section.items,
                      {
                        id: `${section.id}-${Date.now()}`,
                        catalog_id: catalog[0]?.id ?? null,
                        qty_kind: "per_square",
                        qty_factor: 1,
                        edge: null,
                        waste: false,
                        note: "",
                        optional: false,
                      },
                    ],
                  })
                }
              >
                <Plus /> Add material line
              </Button>
            </div>
          </fieldset>
        ))}
      </div>

      <Button
        type="button"
        variant="outline"
        className="mt-4"
        onClick={() =>
          setSections((prev) => [
            ...prev,
            { id: `section-${Date.now()}`, title: "New section", body: "", items: [] },
          ])
        }
      >
        <Plus /> Add section
      </Button>

      <div className="mt-6 grid gap-2">
        <Label htmlFor="pt-terms">Terms, payment schedule & warranty wording</Label>
        <Textarea id="pt-terms" rows={9} value={terms} onChange={(e) => setTerms(e.target.value)} />
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button onClick={() => void save()} disabled={busy || !dirty}>
          {busy ? <Loader2 className="animate-spin" /> : <Save />} Save template
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void remove()}>
          <Trash2 /> Delete template
        </Button>
        {dirty && <span className="text-sm text-muted-foreground">Unsaved changes</span>}
      </div>
    </div>
  );
}

function CreateFromTemplateDialog({
  template,
  companyId,
  catalog,
  rate,
  leads,
  onClose,
  onCreated,
}: {
  template: ProposalTemplateRow;
  companyId: string;
  catalog: ProposalCatalogEntry[];
  rate: { low_cents: number; high_cents: number } | null;
  leads: Lead[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [leadId, setLeadId] = useState("none");
  const [fields, setFields] = useState({
    area: "",
    pitch: "",
    facets: "",
    pipes: "4",
    eave: "",
    rake: "",
    ridge: "",
    hip: "",
    valley: "",
  });
  const [amountOverride, setAmountOverride] = useState("");
  // Detachable structures from the roof report (patio cover, shed,
  // separate building): each becomes its own proposal section with its
  // own subtotal, priced separately — never added into the main-house
  // area above (Fredy's scope rule).
  const [detachables, setDetachables] = useState<{ label: string; area: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const assembliesQuery = useQuery(roofAssembliesQuery(companyId));
  // The template's linked assembly (migration 0088): its stack is the
  // proposal's materials, resolved fresh at fill time — an assembly edit
  // since the template was saved is already in this list.
  const linkedAssembly: RoofAssemblyRow | null = template.assembly_id
    ? ((assembliesQuery.data ?? []).find((assembly) => assembly.id === template.assembly_id) ??
      null)
    : null;
  const set = (key: keyof typeof fields) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setFields((prev) => ({ ...prev, [key]: e.target.value }));
  const num = (value: string) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };
  const measurement: ProposalMeasurement = {
    area_sqft: num(fields.area),
    pitch: num(fields.pitch) || undefined,
    facet_count: num(fields.facets) || undefined,
    pipes: num(fields.pipes),
    edges: {
      eave_lf: num(fields.eave),
      rake_lf: num(fields.rake),
      ridge_lf: num(fields.ridge),
      hip_lf: num(fields.hip),
      valley_lf: num(fields.valley),
    },
    detachable_sections: detachables
      .filter((row) => row.label.trim() && num(row.area) > 0)
      .map((row) => ({ label: row.label.trim(), area_sqft: num(row.area) })),
  };
  const filled = useMemo(() => {
    if (measurement.area_sqft <= 0) return null;
    return fillProposalFromTemplate({
      system: template.system,
      template: {
        name: template.name,
        waste_pct: template.waste_pct,
        terms: template.terms,
        sections: template.sections,
      },
      catalog,
      measurement,
      rate,
      assembly: linkedAssembly ? { name: linkedAssembly.name, items: linkedAssembly.items } : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template, catalog, rate, linkedAssembly, JSON.stringify(measurement)]);
  const lead = leads.find((l) => l.id === leadId);

  async function create() {
    if (!filled) return;
    // Last gate before the customer: template seeds carry bracketed
    // "[… — edit]" placeholders, and a proposal created without
    // filling them prints the instructions themselves to the
    // homeowner. Warn prominently and let the roofer decide.
    const unresolved = findUnresolvedPlaceholders(`${filled.scope_text}\n${filled.terms_text}`);
    if (
      unresolved.length &&
      !confirm(
        `This proposal still has unfilled template placeholders:\n\n${unresolved.slice(0, 5).join("\n")}${unresolved.length > 5 ? `\n…and ${unresolved.length - 5} more` : ""}\n\nThey will be printed in the customer's proposal exactly as written. Create it anyway?`,
      )
    )
      return;
    setBusy(true);
    try {
      const amountDollars =
        amountOverride.trim() !== "" ? Number(amountOverride) : filled.amount_cents / 100;
      const details = proposalSchema.parse({
        title: `${template.system} proposal${lead ? ` — ${lead.name}` : ""}`,
        category: template.system,
        is_template: false,
        lead_id: lead ? lead.id : null,
        scope: filled.scope_text,
        terms: filled.terms_text,
        amount: amountDollars,
      });
      const id = crypto.randomUUID();
      // White-label: the proposal header carries THIS company's own
      // identity (name/phone from its records), never the platform's.
      const { loadCompanyIdentity } = await import("@/lib/company-identity");
      const identity = await loadCompanyIdentity(supabase as never, companyId);
      const path = await uploadProposalPdf(
        id,
        await generateProposalPdf(details, lead, undefined, {
          name: identity.name,
          phone: identity.phone,
        }),
      );
      const { error } = await supabase
        .from("proposals")
        .insert({ ...details, company_id: companyId, file_path: path, id })
        .select("*")
        .single();
      if (error) {
        await supabase.storage.from("roofing-proposals").remove([path]);
        throw error;
      }
      toast.success("Proposal draft created from the template");
      onCreated();
    } catch (e) {
      toast.error(friendlyError(e, "Could not create the proposal"));
    } finally {
      setBusy(false);
    }
  }

  const measureFields: { key: keyof typeof fields; label: string }[] = [
    { key: "area", label: "Roof area (sq ft)" },
    { key: "pitch", label: "Pitch (rise / 12)" },
    { key: "facets", label: "Roof sections" },
    { key: "pipes", label: "Pipes / vents" },
    { key: "eave", label: "Eaves (LF)" },
    { key: "rake", label: "Rakes (LF)" },
    { key: "ridge", label: "Ridge (LF)" },
    { key: "hip", label: "Hips (LF)" },
    { key: "valley", label: "Valleys (LF)" },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>New {template.system} proposal from template</DialogTitle>
          <DialogDescription>
            Enter the measurement — from a roof report or by hand — and the template prices the
            whole proposal. The draft stays fully editable before you share it.
            {linkedAssembly && (
              <>
                {" "}
                This template is linked to the <strong>{linkedAssembly.name}</strong> assembly, so
                the materials below are the assembly's stack, resolved for this roof.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="cft-customer">Customer</Label>
            <select
              id="cft-customer"
              className={selectClass}
              value={leadId}
              onChange={(e) => setLeadId(e.target.value)}
            >
              <option value="none">No customer selected</option>
              {leads.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {measureFields.map(({ key, label }) => (
              <div key={key} className="grid gap-1.5">
                <Label htmlFor={`cft-${key}`}>{label}</Label>
                <Input
                  id={`cft-${key}`}
                  type="number"
                  min={0}
                  step="any"
                  value={fields[key]}
                  onChange={set(key)}
                />
              </div>
            ))}
          </div>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label>Detachable structures (priced separately)</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDetachables((rows) => [...rows, { label: "", area: "" }])}
              >
                <Plus className="size-4" /> Add structure
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              If the roof report split off a patio cover, shed or separate building, add it here —
              the area above stays the main house only. Each structure becomes its own section with
              its own subtotal, outside the proposal total.
            </p>
            {detachables.map((row, index) => (
              <div key={index} className="flex items-end gap-2">
                <div className="grid flex-1 gap-1.5">
                  <Label htmlFor={`cft-detach-label-${index}`}>Structure</Label>
                  <Input
                    id={`cft-detach-label-${index}`}
                    placeholder="Patio cover"
                    value={row.label}
                    onChange={(e) =>
                      setDetachables((rows) =>
                        rows.map((r, i) => (i === index ? { ...r, label: e.target.value } : r)),
                      )
                    }
                  />
                </div>
                <div className="grid w-36 gap-1.5">
                  <Label htmlFor={`cft-detach-area-${index}`}>Area (sq ft)</Label>
                  <Input
                    id={`cft-detach-area-${index}`}
                    type="number"
                    min={0}
                    step="any"
                    value={row.area}
                    onChange={(e) =>
                      setDetachables((rows) =>
                        rows.map((r, i) => (i === index ? { ...r, area: e.target.value } : r)),
                      )
                    }
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove structure ${index + 1}`}
                  onClick={() => setDetachables((rows) => rows.filter((_, i) => i !== index))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </div>

          {filled ? (
            <div className="grid gap-4 rounded-lg border border-border p-4">
              <p className="text-sm text-muted-foreground">
                {filled.squares.toFixed(2)} squares · waste {filled.waste_pct}% · materials build-up{" "}
                <strong className="text-foreground">{money(filled.materials_cents)}</strong>
                {filled.rate_range_cents && (
                  <>
                    {" "}
                    · installed rate range{" "}
                    <strong className="text-foreground">
                      {money(filled.rate_range_cents.low)} – {money(filled.rate_range_cents.high)}
                    </strong>
                  </>
                )}
              </p>
              <div className="grid gap-3">
                {filled.sections.map((section) => (
                  <div key={section.id}>
                    <h4 className="text-sm font-semibold">{section.title}</h4>
                    {section.detachable ? (
                      <p className="mt-1 text-sm text-muted-foreground">
                        {section.body}{" "}
                        {section.subtotal_cents != null && (
                          <strong className="text-foreground">
                            Separate subtotal: {money(section.subtotal_cents)} — not in the proposal
                            total.
                          </strong>
                        )}
                      </p>
                    ) : section.lines.length === 0 ? (
                      <p className="text-sm text-muted-foreground">Scope wording only.</p>
                    ) : (
                      <ul className="mt-1 grid gap-0.5 text-sm">
                        {section.lines.map((line) => (
                          <li
                            key={line.catalog_id}
                            className="flex flex-wrap justify-between gap-2"
                          >
                            <span>
                              {line.item} — {line.qty} {line.unit}
                            </span>
                            <span>{money(line.line_cents)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
              {filled.alternatives.length > 0 && (
                <p className="text-sm text-muted-foreground">
                  Alternative assembly lines in this template are not priced in:{" "}
                  {filled.alternatives
                    .map((line) => `${line.item} — ${line.qty} ${line.unit}`)
                    .join("; ")}
                  . To price one, open the template, untick "Alternative (not priced)" on it and
                  tick it on the line it replaces.
                </p>
              )}
              {filled.rate_check.warnings.map((warning) => (
                <p key={warning} className="flex gap-2 text-sm text-amber-600 dark:text-amber-500">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {warning}
                </p>
              ))}
              <div className="grid max-w-xs gap-2">
                <Label htmlFor="cft-amount">Proposal total ($)</Label>
                <Input
                  id="cft-amount"
                  type="number"
                  min={0}
                  step="0.01"
                  placeholder={(filled.amount_cents / 100).toFixed(2)}
                  value={amountOverride}
                  onChange={(e) => setAmountOverride(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Starts at the middle of this system's installed rate range. Change it freely — the
                  saved proposal is yours to edit.
                  {filled.detachable_total_cents != null &&
                    ` Detachable structures add ${money(filled.detachable_total_cents)} if you include them — raise the total yourself only if you take that work on.`}
                </p>
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
              Enter the roof area to price the proposal from the template.
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" disabled={busy || !filled} onClick={() => void create()}>
              {busy ? <Loader2 className="animate-spin" /> : <FileText />} Create proposal draft
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
