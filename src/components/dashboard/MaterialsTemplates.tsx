import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImageOff, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { COST_CATEGORIES } from "@/lib/advanced-estimate";
import { ROOF_TYPES } from "@/lib/instant-estimate-schema";
import { WASTE_SCENARIOS } from "@/lib/pricing-templates";
import { money } from "@/lib/crm-schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Field, Choice } from "./CrmControls";
import { usePlatformOwner } from "./platform-owner-context";

type MaterialRow = {
  id: string;
  system: string;
  item: string;
  description: string;
  category: string;
  unit: string;
  unit_cents: number;
  photo_url: string | null;
};

const categoryLabel = (value: string) => value.replaceAll("_", " ");

/** Short tab label for a roof system: "Metal Roof" → "Metal", "TPO" → "TPO". */
const systemTabLabel = (system: string) => system.replace(/ Roof$/, "");

type RoofSystem = (typeof ROOF_TYPES)[number];

export function MaterialsTemplates() {
  // Stage BV: this list IS the shared platform catalog (roof_cost_catalog);
  // writes are platform-gated (migration 0127), so other companies see
  // it read-only. Their own per-system pricing lives in proposal templates.
  const platformOwner = usePlatformOwner();
  const [activeSystem, setActiveSystem] = useState<RoofSystem>("Metal Roof");
  const query = useQuery({
    queryKey: ["roof-material-templates"],
    queryFn: async () => {
      const { data, error } = await supabase.from("roof_cost_catalog").select("*").order("item");
      if (error) throw error;
      return (data ?? []) as unknown as MaterialRow[];
    },
  });
  const materials = query.data ?? [];
  return (
    <section className="mt-12 border-t border-border pt-8">
      <h3 className="text-xl font-bold">Materials by roof system</h3>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Your standard material stack for each roof system, with a photo and the product information
        beside it. Pick a roof system below to see only its materials. When a measured roof is
        imported into the detailed estimator, its material lines are priced from this list
        automatically — keep the prices current and the proposals price themselves. Material
        calculations are shown at waste scenarios of {WASTE_SCENARIOS.join("% / ")}% (the takeoff
        applies 10% on flat roofs and 12–15% by complexity unless a job sets its own waste %).
      </p>
      {!platformOwner && (
        <p className="mt-2 max-w-3xl rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          This list is the shared platform catalog, maintained by Roofer Masters — it is read-only
          here. Your own per-system pricing lives in Proposal templates.
        </p>
      )}
      {query.error ? (
        <p className="mt-6 text-destructive">Could not load materials.</p>
      ) : query.isLoading ? (
        <p className="mt-6">Loading…</p>
      ) : (
        <>
          <Tabs
            value={activeSystem}
            onValueChange={(value) => setActiveSystem(value as RoofSystem)}
            className="mt-8"
          >
            <TabsList aria-label="Roof system materials" className="h-auto flex-wrap">
              {ROOF_TYPES.map((system) => {
                const count = materials.filter((m) => m.system === system).length;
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
          <SystemMaterials
            key={activeSystem}
            system={activeSystem}
            materials={materials.filter((m) => m.system === activeSystem)}
          />
        </>
      )}
    </section>
  );
}

function SystemMaterials({
  system,
  materials,
}: {
  system: (typeof ROOF_TYPES)[number];
  materials: MaterialRow[];
}) {
  const platformOwner = usePlatformOwner();
  const [adding, setAdding] = useState(false);
  return (
    <div className="mt-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h4 className="text-lg font-bold">
          {system}{" "}
          <span className="text-sm font-medium text-muted-foreground">
            · {materials.length} material{materials.length === 1 ? "" : "s"}
          </span>
        </h4>
        {!adding && platformOwner && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus /> Add a material
          </Button>
        )}
      </div>
      {adding && platformOwner && <MaterialForm system={system} onDone={() => setAdding(false)} />}
      {materials.length === 0 && !adding ? (
        <p className="rounded-lg border border-dashed border-border p-5 text-sm text-muted-foreground">
          {platformOwner
            ? `No materials yet for ${system}. Add your standard stack — underlayment, covering, flashing, fasteners — and measured estimates will price from it automatically.`
            : `No materials yet for ${system}.`}
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {materials.map((material) => (
            <MaterialCard key={material.id} material={material} />
          ))}
        </div>
      )}
    </div>
  );
}

function MaterialCard({ material }: { material: MaterialRow }) {
  const platformOwner = usePlatformOwner();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (!confirm(`Delete "${material.item}" from the ${material.system} template?`)) return;
    setBusy(true);
    const { error } = await supabase.from("roof_cost_catalog").delete().eq("id", material.id);
    setBusy(false);
    if (error) {
      toast.error("Could not delete the material");
      return;
    }
    await qc.invalidateQueries({ queryKey: ["roof-material-templates"] });
    await qc.invalidateQueries({ queryKey: ["roof-cost-catalog"] });
    toast.success("Material deleted");
  }
  if (editing)
    return (
      <MaterialForm
        system={material.system as (typeof ROOF_TYPES)[number]}
        material={material}
        onDone={() => setEditing(false)}
      />
    );
  return (
    <article className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
      {material.photo_url ? (
        <img
          src={material.photo_url}
          alt={material.item}
          loading="lazy"
          className="h-40 w-full object-cover"
        />
      ) : (
        <div className="flex h-40 w-full items-center justify-center bg-muted text-muted-foreground">
          <ImageOff className="size-8" />
        </div>
      )}
      <div className="flex flex-1 flex-col p-4">
        <h5 className="font-semibold leading-snug">{material.item}</h5>
        {material.description && (
          <p className="mt-1.5 text-sm text-muted-foreground">{material.description}</p>
        )}
        <div className="mt-auto flex flex-wrap items-end justify-between gap-2 pt-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {categoryLabel(material.category)}
            </p>
            <p className="font-bold">
              {money(material.unit_cents)}{" "}
              <span className="text-sm font-medium text-muted-foreground">/ {material.unit}</span>
            </p>
          </div>
          {platformOwner && (
            <div className="flex gap-1">
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Edit ${material.item}`}
                onClick={() => setEditing(true)}
              >
                <Pencil />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Delete ${material.item}`}
                disabled={busy}
                onClick={() => void remove()}
              >
                <Trash2 />
              </Button>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

function MaterialForm({
  system,
  material,
  onDone,
}: {
  system: (typeof ROOF_TYPES)[number];
  material?: MaterialRow;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    item: material?.item ?? "",
    description: material?.description ?? "",
    category: material?.category ?? "materials",
    unit: material?.unit ?? "each",
    price: material ? String(material.unit_cents / 100) : "",
    photo_url: material?.photo_url ?? "",
  });
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!form.item.trim()) {
      toast.error("Give the material a name");
      return;
    }
    const price = Number(form.price);
    if (!Number.isFinite(price) || price < 0) {
      toast.error("Enter a valid price per unit");
      return;
    }
    setBusy(true);
    const data = {
      system,
      item: form.item.trim(),
      description: form.description.trim(),
      category: form.category,
      unit: form.unit.trim() || "each",
      unit_cents: Math.round(price * 100),
      photo_url: form.photo_url.trim() || null,
    };
    // description/photo_url are added by migration 0071; the generated
    // client types predate them, so cast to the generated shapes.
    const result = material
      ? await supabase
          .from("roof_cost_catalog")
          .update(data as unknown as Database["public"]["Tables"]["roof_cost_catalog"]["Update"])
          .eq("id", material.id)
      : await supabase
          .from("roof_cost_catalog")
          .insert(data as unknown as Database["public"]["Tables"]["roof_cost_catalog"]["Insert"]);
    setBusy(false);
    if (result.error) {
      toast.error("Could not save the material");
      return;
    }
    await qc.invalidateQueries({ queryKey: ["roof-material-templates"] });
    await qc.invalidateQueries({ queryKey: ["roof-cost-catalog"] });
    toast.success(material ? "Material updated" : "Material added");
    onDone();
  }
  return (
    <form
      className="mb-4 rounded-lg border border-border bg-card p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Material name">
          <Input
            required
            value={form.item}
            onChange={(e) => setForm({ ...form, item: e.target.value })}
            placeholder="e.g. Polystick XFR underlayment"
          />
        </Field>
        <Choice
          label="Cost category"
          value={form.category}
          onChange={(v) => setForm({ ...form, category: v })}
          options={COST_CATEGORIES.map((v) => ({ value: v, label: categoryLabel(v) }))}
        />
        <Field label="Unit">
          <Input
            required
            value={form.unit}
            onChange={(e) => setForm({ ...form, unit: e.target.value })}
            placeholder="roll, bundle, square, each…"
          />
        </Field>
        <Field label="Price per unit ($)">
          <Input
            required
            type="number"
            min={0}
            step="0.01"
            value={form.price}
            onChange={(e) => setForm({ ...form, price: e.target.value })}
          />
        </Field>
      </div>
      <div className="mt-4">
        <Field label="Product information">
          <Textarea
            rows={3}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="What it is, specs, approvals, coverage — what a new hire should know at a glance."
          />
        </Field>
      </div>
      <div className="mt-4 flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <Field label="Photo URL">
            <Input
              value={form.photo_url}
              onChange={(e) => setForm({ ...form, photo_url: e.target.value })}
              placeholder="/materials/xfr-underlayment.jpg or https://…"
            />
          </Field>
        </div>
        {form.photo_url.trim() && (
          <img
            src={form.photo_url.trim()}
            alt=""
            className="h-16 w-24 shrink-0 rounded object-cover"
          />
        )}
      </div>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          <Save /> {material ? "Save changes" : "Add material"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          <X /> Cancel
        </Button>
      </div>
    </form>
  );
}
