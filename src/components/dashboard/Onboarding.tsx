import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Circle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resolveCompanyContext } from "@/lib/company-context";
import {
  companySetupSchema,
  deriveOnboardingChecklist,
  type OnboardingStepKey,
} from "@/lib/subscription";
import { useCrm } from "./CrmContext";
import { Field } from "./CrmControls";

// crm_company_profiles / crm_company_onboarding_steps and the
// create_crm_company_with_setup RPC arrive with migration 0100; the
// generated Supabase types pick them up when the migration is applied
// and types are regenerated. Until then these reads/writes go through
// the same scoped untyped handle the storm follow-ups use for 0096.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

type StepRow = { step_key: string };

async function loadMyCompany() {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from("crm_company_memberships")
    .select("company_id, user_id, role")
    .eq("user_id", user.id);
  if (error) throw error;
  const resolved = resolveCompanyContext(
    user.id,
    (data ?? []).map((row) => ({
      company_id: row.company_id as string,
      user_id: row.user_id as string,
      role: row.role as string,
    })),
  );
  return resolved.ok ? { companyId: resolved.companyId, role: resolved.role } : null;
}

/**
 * Self-serve signup, second half: a signed-in account with no workspace
 * yet creates its company here. The RPC (migration 0100) creates the
 * company, the owner membership, the profile, the default trial
 * subscription and the dashboard owner role in one transaction — the new
 * tenant is isolated from every other company by the same membership RLS
 * as everyone else.
 */
export function CompanySetupForm({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [serviceArea, setServiceArea] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = companySetupSchema.safeParse({ name, phone, serviceArea });
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Check the company details.");
      return;
    }
    setBusy(true);
    setProblem("");
    try {
      const { error } = await db.rpc("create_crm_company_with_setup", {
        p_name: parsed.data.name,
        p_phone: parsed.data.phone,
        p_service_area: parsed.data.serviceArea,
      });
      if (error) throw error;
      toast.success("Your workspace is ready");
      onCreated();
    } catch (err) {
      setProblem(
        err instanceof Error ? err.message : "The workspace could not be created. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4 text-left">
      <Field label="Company name">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Sunshine Roofing LLC"
          required
          maxLength={120}
        />
      </Field>
      <Field label="Company phone">
        <Input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="e.g. 305-555-0100"
          type="tel"
          maxLength={40}
        />
      </Field>
      <Field label="Areas you serve">
        <Input
          value={serviceArea}
          onChange={(e) => setServiceArea(e.target.value)}
          placeholder="e.g. Miami-Dade and Broward"
          maxLength={160}
        />
      </Field>
      {problem && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {problem}
        </p>
      )}
      <Button type="submit" disabled={busy} className="h-11">
        {busy && <Loader2 className="animate-spin" />}
        Create my workspace
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        Free while you set up — billing isn't turned on, and you're never charged without choosing a
        plan first.
      </p>
    </form>
  );
}

/**
 * Guided first run: shown on the overview until every step is done.
 * Steps complete three ways — the signup form pre-completes company
 * details, the company profile card completes them later, and the owner
 * can mark any step done (or reopen it) here.
 */
export function OnboardingChecklist() {
  const qc = useQueryClient();
  const { go } = useCrm();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const checklist = useQuery({
    queryKey: ["onboarding-checklist"],
    queryFn: async () => {
      const mine = await loadMyCompany();
      if (!mine) return null;
      const { data, error } = await db
        .from("crm_company_onboarding_steps")
        .select("step_key")
        .eq("company_id", mine.companyId);
      if (error) throw error;
      return {
        ...mine,
        checklist: deriveOnboardingChecklist(
          ((data ?? []) as StepRow[]).map((row) => row.step_key),
        ),
      };
    },
  });

  if (checklist.isPending || checklist.error || !checklist.data) return null;
  const { companyId, role, checklist: derived } = checklist.data;
  if (role !== "owner" && role !== "admin") return null;
  if (derived.allDone) return null;

  async function setStep(key: OnboardingStepKey, done: boolean) {
    setBusyKey(key);
    try {
      const { error } = done
        ? await db
            .from("crm_company_onboarding_steps")
            .insert({ company_id: companyId, step_key: key })
        : await db
            .from("crm_company_onboarding_steps")
            .delete()
            .eq("company_id", companyId)
            .eq("step_key", key);
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["onboarding-checklist"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The checklist could not be updated.");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section aria-label="Get started" className="mb-8 rounded-2xl border border-border bg-card p-5">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xl font-bold">Get your workspace ready</h2>
        <span className="text-sm text-muted-foreground">
          {derived.completedCount} of {derived.totalCount} done
        </span>
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        Four quick steps and the CRM is working the way your company works.
      </p>
      <ol className="grid gap-3">
        {derived.steps.map((step) => (
          <li
            key={step.key}
            className="flex flex-wrap items-start gap-3 rounded-xl border border-border p-3"
          >
            {step.done ? (
              <Check className="mt-0.5 size-5 shrink-0 text-primary" aria-label="Done" />
            ) : (
              <Circle className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-label="To do" />
            )}
            <div className="min-w-0 flex-1">
              <p className={`font-medium ${step.done ? "text-muted-foreground line-through" : ""}`}>
                {step.title}
              </p>
              <p className="text-sm text-muted-foreground">{step.description}</p>
            </div>
            <span className="flex gap-2">
              {step.section && !step.done && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => go(step.section as string)}
                >
                  {step.actionLabel}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant={step.done ? "ghost" : "secondary"}
                disabled={busyKey === step.key}
                onClick={() => void setStep(step.key, !step.done)}
              >
                {busyKey === step.key && <Loader2 className="animate-spin" />}
                {step.done ? "Reopen" : "Mark done"}
              </Button>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

type CompanyProfileData = {
  companyId: string;
  role: string;
  companyName: string;
  phone: string;
  serviceArea: string;
};

/**
 * Company details card for Team & access: the name, phone and service
 * area collected at signup, editable by the owner. Saving a complete
 * profile also completes the first onboarding step.
 */
export function CompanyProfileCard() {
  const profile = useQuery({
    queryKey: ["company-profile"],
    queryFn: async (): Promise<CompanyProfileData | null> => {
      const mine = await loadMyCompany();
      if (!mine) return null;
      const [{ data: company, error: companyError }, { data: prof, error: profileError }] =
        await Promise.all([
          supabase.from("crm_companies").select("id, name").eq("id", mine.companyId).maybeSingle(),
          db
            .from("crm_company_profiles")
            .select("phone, service_area")
            .eq("company_id", mine.companyId)
            .maybeSingle(),
        ]);
      if (companyError) throw companyError;
      if (profileError) throw profileError;
      return {
        companyId: mine.companyId,
        role: mine.role,
        companyName: (company?.name as string) ?? "",
        phone: (prof?.phone as string | null) ?? "",
        serviceArea: (prof?.service_area as string | null) ?? "",
      };
    },
  });

  if (profile.isPending || profile.error || !profile.data) return null;
  return <CompanyProfileForm key={profile.data.companyId} data={profile.data} />;
}

function CompanyProfileForm({ data }: { data: CompanyProfileData }) {
  const qc = useQueryClient();
  const [name, setName] = useState(data.companyName);
  const [phone, setPhone] = useState(data.phone);
  const [serviceArea, setServiceArea] = useState(data.serviceArea);
  const [busy, setBusy] = useState(false);
  const isAdmin = data.role === "owner" || data.role === "admin";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const parsed = companySetupSchema.safeParse({ name, phone, serviceArea });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Check the company details.");
      return;
    }
    setBusy(true);
    try {
      const { error: nameError } = await supabase
        .from("crm_companies")
        .update({ name: parsed.data.name })
        .eq("id", data.companyId);
      if (nameError) throw nameError;
      const { error: profileError } = await db.from("crm_company_profiles").upsert({
        company_id: data.companyId,
        phone: parsed.data.phone || null,
        service_area: parsed.data.serviceArea || null,
      });
      if (profileError) throw profileError;
      if (parsed.data.phone && parsed.data.serviceArea) {
        // Completing the profile completes the first onboarding step; a
        // duplicate insert just means it was already done.
        await db
          .from("crm_company_onboarding_steps")
          .insert({ company_id: data.companyId, step_key: "company_details" });
        await qc.invalidateQueries({ queryKey: ["onboarding-checklist"] });
      }
      toast.success("Company details saved");
      await qc.invalidateQueries({ queryKey: ["company-profile"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Company details could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-10 border-t border-border pt-8">
      <h2 className="text-lg font-semibold">Company details</h2>
      <p className="mb-4 mt-1 max-w-2xl text-sm text-muted-foreground">
        What prints on your proposals, invoices and permit packets.
      </p>
      <form className="grid max-w-2xl gap-4" onSubmit={(e) => void save(e)}>
        <Field label="Company name">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={!isAdmin}
            maxLength={120}
          />
        </Field>
        <Field label="Company phone">
          <Input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={!isAdmin}
            type="tel"
            maxLength={40}
          />
        </Field>
        <Field label="Areas you serve">
          <Input
            value={serviceArea}
            onChange={(e) => setServiceArea(e.target.value)}
            disabled={!isAdmin}
            maxLength={160}
          />
        </Field>
        {isAdmin && (
          <span>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              Save company details
            </Button>
          </span>
        )}
      </form>
    </div>
  );
}
