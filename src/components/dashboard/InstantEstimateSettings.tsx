import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Save } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ROOF_TYPES, rateSchema } from "@/lib/instant-estimate-schema";
import { SUGGESTED_RATES } from "@/lib/pricing-templates";
import { MaterialsTemplates } from "./MaterialsTemplates";
import { RoofAssemblies } from "./RoofAssemblies";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, SectionHeading } from "./CrmControls";
import { usePlatformOwner } from "./platform-owner-context";
import { toast } from "sonner";
export function InstantEstimateSettings() {
  // Stage BV: instant_roof_rates are platform reference data — they
  // feed the platform's public website estimator — and their writes
  // are gated to the platform company (migration 0127). Other
  // companies see the rates read-only; their own pricing surfaces
  // (proposal templates, roof assemblies below) stay fully editable.
  const platformOwner = usePlatformOwner();
  const query = useQuery({
    queryKey: ["owner-instant-rates"],
    queryFn: async () => {
      const { data, error } = await supabase.from("instant_roof_rates").select("*");
      if (error) throw error;
      return data ?? [];
    },
  });
  return (
    <div>
      <SectionHeading title="Roof pricing & materials templates" />
      {platformOwner ? (
        <p className="mb-6 text-sm text-muted-foreground">
          Your price for every roof system, in one place. The installed USD price per roofing square
          (100 sq ft) below feeds the website instant estimator automatically — change a number here
          and the next estimate a customer gets uses it. Only enabled rates appear in customer
          estimates; final quotes require inspection. The suggested starting numbers come from your
          own past proposals and current Miami-Dade / Broward market rates — adjust them to your
          numbers.
        </p>
      ) : (
        <p className="mb-6 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          These are the platform's installed rates for every roof system, maintained by Roofer
          Masters; enabled rates feed the website instant estimator. They are read-only here — your
          own per-system pricing lives in Proposal templates and in your roof assemblies below.
        </p>
      )}
      {query.error ? (
        <p className="text-destructive">Could not load pricing.</p>
      ) : query.isLoading ? (
        <p>Loading…</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {ROOF_TYPES.map((category) => {
            const rate = query.data?.find((r) => r.category === category);
            return (
              <Rate
                key={`${category}-${rate?.low_cents}-${rate?.high_cents}-${rate?.enabled}`}
                category={category}
                low={rate?.low_cents ?? 0}
                high={rate?.high_cents ?? 0}
                active={rate?.enabled ?? false}
              />
            );
          })}
        </div>
      )}
      <MaterialsTemplates />
      <RoofAssemblies />
    </div>
  );
}
function Rate({
  category,
  low,
  high,
  active,
}: {
  category: (typeof ROOF_TYPES)[number];
  low: number;
  high: number;
  active: boolean;
}) {
  const platformOwner = usePlatformOwner();
  const qc = useQueryClient();
  const [min, setMin] = useState(String(low / 100 || ""));
  const [max, setMax] = useState(String(high / 100 || ""));
  const [enabled, setEnabled] = useState(active);
  const [busy, setBusy] = useState(false);
  async function save() {
    // Validation and the save itself fail differently: a bad number is
    // the roofer's to fix, a failed save is not — don't blame the
    // numbers for a network or permission error.
    let data: ReturnType<typeof rateSchema.parse>;
    try {
      data = rateSchema.parse({
        category,
        low_cents: Math.round(Number(min) * 100),
        high_cents: Math.round(Number(max) * 100),
        enabled,
      });
    } catch {
      toast.error("Enter a positive minimum and a maximum at least as high.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.from("instant_roof_rates").upsert(data);
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["owner-instant-rates"] });
      await qc.invalidateQueries({ queryKey: ["instant-rates"] });
      toast.success("Roof pricing saved");
    } catch {
      toast.error("Could not save pricing. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="rounded-lg border border-border bg-card p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3 className="font-bold">{category}</h3>
      <p className="mb-4 mt-1 text-xs text-muted-foreground">
        Suggested from: {SUGGESTED_RATES[category].basis}
      </p>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Minimum ($/square)">
          <Input
            required
            disabled={!platformOwner}
            type="number"
            min="0.01"
            step="0.01"
            value={min}
            onChange={(e) => setMin(e.target.value)}
          />
        </Field>
        <Field label="Maximum ($/square)">
          <Input
            required
            disabled={!platformOwner}
            type="number"
            min="0.01"
            step="0.01"
            value={max}
            onChange={(e) => setMax(e.target.value)}
          />
        </Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={enabled}
            disabled={!platformOwner}
            onCheckedChange={(v) => setEnabled(v === true)}
          />
          Enable instant estimates
        </label>
        {platformOwner && (
          <Button size="sm" disabled={busy}>
            <Save />
            Save
          </Button>
        )}
      </div>
    </form>
  );
}
