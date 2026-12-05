import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { ROOF_TYPES } from "@/lib/instant-estimate-schema";
import {
  ASSEMBLY_SEEDS,
  EDGE_KINDS,
  EDGE_LABELS,
  QTY_KINDS,
  QTY_KIND_LABELS,
  formatQtyRule,
  newAssemblyItemId,
  resolveAssemblySeed,
  roofAssemblyContentSchema,
  type AssemblyCatalogEntry,
  type AssemblySystem,
  type RoofAssemblyContent,
  type RoofAssemblyItem,
  type RoofAssemblyRow,
} from "@/lib/roof-assemblies";
import { money } from "@/lib/crm-schema";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "./CrmControls";
import {
  assemblyCatalogQuery,
  createStarterAssemblies,
  deleteRoofAssembly,
  resolveAssemblyCompanyId,
  roofAssembliesQuery,
  saveRoofAssembly,
} from "./roof-assembly-data";

const inputClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const labelClass = "mb-1 block text-xs font-medium text-muted-foreground";

/** Short tab label for a roof system: "Metal Roof" → "Metal", "TPO" → "TPO". */
const systemTabLabel = (system: string) => system.replace(/ Roof$/, "");

export function RoofAssemblies() {
  const qc = useQueryClient();
  const [activeSystem, setActiveSystem] = useState<AssemblySystem>("Metal Roof");
  const [busy, setBusy] = useState(false);
  const companyQuery = useQuery({
    queryKey: ["roof-assemblies-company"],
    queryFn: resolveAssemblyCompanyId,
  });
  const companyId = companyQuery.data ?? null;
  const assembliesQuery = useQuery(roofAssembliesQuery(companyId));
  const catalogQuery = useQuery(assemblyCatalogQuery);
  const assemblies = assembliesQuery.data ?? [];
  const catalog = catalogQuery.data ?? [];
  const missingStarters = ASSEMBLY_SEEDS.filter(
    (seed) => !assemblies.some((assembly) => assembly.name === seed.name),
  );

  async function createStarters() {
    if (!companyId) return;
    setBusy(true);
    try {
      const starters: RoofAssemblyContent[] = missingStarters.map((seed) => {
        const { items } = resolveAssemblySeed(seed, catalog);
        return {
          name: seed.name,
          system: seed.system,
          description: seed.description,
          items,
        };
      });
      await createStarterAssemblies(companyId, starters);
      await qc.invalidateQueries({ queryKey: ["roof-assemblies", companyId] });
      await qc.invalidateQueries({ queryKey: ["permit-workspace"] });
      toast.success("Starter assemblies created — edit any of them below.");
    } catch {
      toast.error("Could not create the starter assemblies.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-12 border-t border-border pt-8">
      <h3 className="text-xl font-bold">Roof assemblies</h3>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        An assembly is the complete material stack for one way of building a roof — “Metal —
        Polyglass XFR” and “Metal — VersaShield + 30 lb felt” are different assemblies because the
        underlayment stack differs. When a permit application names an assembly, the permit packet
        prints exactly this bill of materials, and proposals and material orders are built from the
        same stack — what gets permitted is what gets proposed and ordered.
      </p>
      {companyQuery.isLoading || assembliesQuery.isLoading || catalogQuery.isLoading ? (
        <p className="mt-6">Loading…</p>
      ) : companyQuery.data === null ? (
        <p className="mt-6 text-destructive">
          Assemblies need a signed-in account with exactly one company membership.
        </p>
      ) : assembliesQuery.error || catalogQuery.error ? (
        <p className="mt-6 text-destructive">Could not load assemblies.</p>
      ) : (
        <>
          {assemblies.length === 0 ? (
            <div className="mt-6 rounded-lg border border-dashed border-border p-5">
              <p className="text-sm text-muted-foreground">
                No assemblies yet. Create the starter set — one or two proven stacks per roof
                system, built from your material catalog — then adjust them to how you actually
                build.
              </p>
              <Button
                className="mt-4"
                size="sm"
                disabled={busy}
                onClick={() => void createStarters()}
              >
                <Plus /> Create starter assemblies
              </Button>
            </div>
          ) : (
            <>
              {missingStarters.length > 0 ? (
                <div className="mt-6">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void createStarters()}
                  >
                    <Plus /> Add the missing starter assemblies ({missingStarters.length})
                  </Button>
                </div>
              ) : null}
              <Tabs
                value={activeSystem}
                onValueChange={(value) => setActiveSystem(value as AssemblySystem)}
                className="mt-8"
              >
                <TabsList aria-label="Roof system assemblies" className="h-auto flex-wrap">
                  {ROOF_TYPES.map((system) => {
                    const count = assemblies.filter((a) => a.system === system).length;
                    return (
                      <TabsTrigger key={system} value={system} className="px-4 py-1.5">
                        {systemTabLabel(system)}
                        <span className="ml-1.5 text-xs font-medium text-muted-foreground">
                          {count}
                        </span>
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </Tabs>
              <SystemAssemblies
                key={activeSystem}
                system={activeSystem}
                assemblies={assemblies.filter((a) => a.system === activeSystem)}
                catalog={catalog.filter((entry) => entry.system === activeSystem)}
                companyId={companyId}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}

function SystemAssemblies({
  system,
  assemblies,
  catalog,
  companyId,
}: {
  system: AssemblySystem;
  assemblies: RoofAssemblyRow[];
  catalog: AssemblyCatalogEntry[];
  companyId: string | null;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="mt-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h4 className="text-lg font-bold">
          {system}{" "}
          <span className="text-sm font-medium text-muted-foreground">
            · {assemblies.length} assembl{assemblies.length === 1 ? "y" : "ies"}
          </span>
        </h4>
        {!adding && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus /> New assembly
          </Button>
        )}
      </div>
      {adding && companyId && (
        <AssemblyEditor
          system={system}
          catalog={catalog}
          companyId={companyId}
          onDone={() => setAdding(false)}
        />
      )}
      {assemblies.length === 0 && !adding ? (
        <p className="rounded-lg border border-dashed border-border p-5 text-sm text-muted-foreground">
          No {system} assemblies yet. Add the stacks you actually install — underlayment first, then
          the covering, trim, fasteners and sealant — and permits will name them.
        </p>
      ) : (
        <div className="space-y-4">
          {assemblies.map((assembly) => (
            <AssemblyCard
              key={assembly.id}
              assembly={assembly}
              catalog={catalog}
              companyId={companyId}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function AssemblyCard({
  assembly,
  catalog,
  companyId,
}: {
  assembly: RoofAssemblyRow;
  catalog: AssemblyCatalogEntry[];
  companyId: string | null;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const catalogById = new Map(catalog.map((entry) => [entry.id, entry]));

  async function remove() {
    if (!companyId) return;
    if (
      !confirm(
        `Delete the assembly "${assembly.name}"? Permit applications that named it keep their record but lose the assembly link.`,
      )
    )
      return;
    setBusy(true);
    try {
      await deleteRoofAssembly(companyId, assembly.id);
      await qc.invalidateQueries({ queryKey: ["roof-assemblies", companyId] });
      await qc.invalidateQueries({ queryKey: ["permit-workspace"] });
      toast.success("Assembly deleted");
    } catch {
      toast.error("Could not delete the assembly");
    } finally {
      setBusy(false);
    }
  }

  if (editing && companyId)
    return (
      <AssemblyEditor
        system={assembly.system as AssemblySystem}
        catalog={catalog}
        companyId={companyId}
        assembly={assembly}
        onDone={() => setEditing(false)}
      />
    );

  return (
    <article className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h5 className="font-semibold leading-snug">{assembly.name}</h5>
          {assembly.description && (
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{assembly.description}</p>
          )}
        </div>
        <div className="flex gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Edit ${assembly.name}`}
            onClick={() => setEditing(true)}
          >
            <Pencil />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Delete ${assembly.name}`}
            disabled={busy}
            onClick={() => void remove()}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
      <ol className="mt-4 space-y-2">
        {assembly.items.map((item) => {
          const entry = item.catalog_id ? catalogById.get(item.catalog_id) : undefined;
          return (
            <li key={item.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="font-medium">
                {entry?.item ?? "Material no longer in the catalog"}
              </span>
              {entry ? (
                <span className="text-muted-foreground">
                  {money(entry.unit_cents)} / {entry.unit}
                </span>
              ) : null}
              <span className="text-muted-foreground">
                {formatQtyRule(item)}
                {item.waste ? " + waste" : ""}
              </span>
              {item.note ? <span className="text-muted-foreground">· {item.note}</span> : null}
              {entry?.description ? (
                <span className="block w-full text-xs text-muted-foreground">
                  {entry.description}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      {assembly.items.length === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">No materials in this stack yet.</p>
      )}
    </article>
  );
}

function AssemblyEditor({
  system,
  catalog,
  companyId,
  assembly,
  onDone,
}: {
  system: AssemblySystem;
  catalog: AssemblyCatalogEntry[];
  companyId: string;
  assembly?: RoofAssemblyRow;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(assembly?.name ?? "");
  const [description, setDescription] = useState(assembly?.description ?? "");
  const [items, setItems] = useState<RoofAssemblyItem[]>(assembly?.items ?? []);
  const [busy, setBusy] = useState(false);

  function patchItem(id: string, patch: Partial<RoofAssemblyItem>) {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }
  function moveItem(index: number, direction: -1 | 1) {
    setItems((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      const [moved] = next.splice(index, 1);
      if (!moved) return current;
      next.splice(target, 0, moved);
      return next;
    });
  }
  function addItem() {
    const first = catalog[0];
    setItems((current) => [
      ...current,
      {
        id: newAssemblyItemId(),
        catalog_id: first?.id ?? null,
        qty_kind: "per_square",
        qty_factor: 1,
        edge: null,
        waste: false,
        note: "",
      },
    ]);
  }

  async function save() {
    try {
      const content = roofAssemblyContentSchema.parse({
        name: name.trim(),
        system,
        description: description.trim(),
        items,
      });
      setBusy(true);
      await saveRoofAssembly(companyId, content, assembly?.id);
      await qc.invalidateQueries({ queryKey: ["roof-assemblies", companyId] });
      await qc.invalidateQueries({ queryKey: ["permit-workspace"] });
      toast.success(assembly ? "Assembly updated" : "Assembly created");
      onDone();
    } catch {
      toast.error("Give the assembly a name and check the material quantities.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="mb-4 rounded-lg border border-border bg-card p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Assembly name">
          <Input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Metal — Polyglass XFR"
            maxLength={160}
          />
        </Field>
        <Field label="Roof system">
          <Input value={system} disabled />
        </Field>
      </div>
      <div className="mt-4">
        <Field label="What this assembly is">
          <Textarea
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="When is this the stack that gets installed and named on the permit?"
            maxLength={4000}
          />
        </Field>
      </div>
      <div className="mt-5 space-y-3">
        {items.map((item, index) => {
          const known = item.catalog_id
            ? catalog.some((entry) => entry.id === item.catalog_id)
            : false;
          return (
            <div key={item.id} className="rounded-md border border-border p-3">
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <div>
                  <label className={labelClass}>Material</label>
                  <select
                    className={inputClass}
                    value={item.catalog_id ?? ""}
                    onChange={(event) =>
                      patchItem(item.id, { catalog_id: event.target.value || null })
                    }
                  >
                    {!known && (
                      <option value={item.catalog_id ?? ""}>
                        {item.catalog_id
                          ? "Material no longer in the catalog"
                          : "Choose a material…"}
                      </option>
                    )}
                    {catalog.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.item} ({entry.unit})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Quantity rule</label>
                  <select
                    className={inputClass}
                    value={item.qty_kind}
                    onChange={(event) => {
                      const kind = event.target.value as RoofAssemblyItem["qty_kind"];
                      patchItem(item.id, {
                        qty_kind: kind,
                        edge: kind === "per_lf" ? (item.edge ?? "perimeter") : null,
                      });
                    }}
                  >
                    {QTY_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {QTY_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Quantity factor</label>
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    value={item.qty_factor}
                    onChange={(event) =>
                      patchItem(item.id, { qty_factor: Number(event.target.value) || 0 })
                    }
                  />
                </div>
                <div>
                  <label className={labelClass}>Edge (per-linear-foot lines)</label>
                  <select
                    className={inputClass}
                    value={item.edge ?? ""}
                    disabled={item.qty_kind !== "per_lf"}
                    onChange={(event) =>
                      patchItem(item.id, {
                        edge: (event.target.value || null) as RoofAssemblyItem["edge"],
                      })
                    }
                  >
                    <option value="">—</option>
                    {EDGE_KINDS.map((edge) => (
                      <option key={edge} value={edge}>
                        {EDGE_LABELS[edge]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={item.waste}
                    onCheckedChange={(value) => patchItem(item.id, { waste: value === true })}
                  />
                  Add waste
                </label>
                <Input
                  className="min-w-48 flex-1"
                  value={item.note}
                  onChange={(event) => patchItem(item.id, { note: event.target.value })}
                  placeholder="Note — coverage, laps, when this line applies…"
                  maxLength={300}
                />
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Move material up"
                    disabled={index === 0}
                    onClick={() => moveItem(index, -1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Move material down"
                    disabled={index === items.length - 1}
                    onClick={() => moveItem(index, 1)}
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Remove material"
                    onClick={() =>
                      setItems((current) => current.filter((row) => row.id !== item.id))
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={addItem}>
          <Plus /> Add material
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          <Save /> {assembly ? "Save changes" : "Create assembly"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          <X /> Cancel
        </Button>
      </div>
    </form>
  );
}
