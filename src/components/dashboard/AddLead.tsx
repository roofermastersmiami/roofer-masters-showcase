import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { createManualLead } from "@/lib/manual-leads.functions";
import {
  MANUAL_LEAD_SOURCE_LABELS,
  MANUAL_LEAD_SOURCES,
  type ManualLeadSource,
} from "@/lib/lead-schema";
import { SERVICE_OPTIONS } from "@/lib/site";
import { Choice, Field } from "./CrmControls";
import { useUiLanguage } from "./CrmContext";
import type { Lead } from "./data";

const NO_SERVICE = "__no_service__";

const blank = {
  name: "",
  phone: "",
  email: "",
  address: "",
  service: NO_SERVICE,
  source: "other" as ManualLeadSource,
  notes: "",
  startMeasurement: true,
};

export function AddLeadButton({ onOpen }: { onOpen: (lead: Lead) => void }) {
  const { t } = useUiLanguage();
  const qc = useQueryClient();
  const create = useServerFn(createManualLead);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      const result = await create({
        data: {
          name: form.name,
          phone: form.phone,
          email: form.email,
          address: form.address,
          service: form.service === NO_SERVICE ? "" : form.service,
          source: form.source,
          notes: form.notes,
          start_measurement: form.startMeasurement,
        },
      });
      const invalidations = [
        qc.invalidateQueries({ queryKey: ["leads"] }),
        qc.invalidateQueries({ queryKey: ["crm-customers"] }),
        qc.invalidateQueries({ queryKey: ["crm-properties"] }),
      ];
      if (result.order_id) {
        invalidations.push(qc.invalidateQueries({ queryKey: ["roof-report-orders"] }));
      }
      await Promise.all(invalidations);
      const lead = qc.getQueryData<Lead[]>(["leads"])?.find((item) => item.id === result.lead_id);
      setOpen(false);
      setForm(blank);
      toast.success(result.order_id ? "Lead added — measurement started" : "Lead added", {
        description: result.created
          ? undefined
          : lead
            ? "That property address was already on file, so the existing lead was opened."
            : "That property address was already on file — find the existing lead in the pipeline.",
      });
      if (lead) onOpen(lead);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add this lead");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        onClick={() => {
          setForm(blank);
          setOpen(true);
        }}
      >
        <Plus /> {t("addLead")}
      </Button>
      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add lead</DialogTitle>
            <DialogDescription>
              Add a referral, door knock, phone call, or other lead by hand. The customer and
              property records are created with it.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field label="Client name">
              <Input
                required
                minLength={2}
                maxLength={100}
                autoComplete="name"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Phone">
                <Input
                  type="tel"
                  maxLength={30}
                  autoComplete="tel"
                  value={form.phone}
                  onChange={(event) => setForm({ ...form, phone: event.target.value })}
                />
              </Field>
              <Field label="Email">
                <Input
                  type="email"
                  maxLength={255}
                  autoComplete="email"
                  value={form.email}
                  onChange={(event) => setForm({ ...form, email: event.target.value })}
                />
              </Field>
            </div>
            <Field label="Property address">
              <Input
                required
                minLength={8}
                maxLength={250}
                autoComplete="street-address"
                placeholder="Full street address"
                value={form.address}
                onChange={(event) => setForm({ ...form, address: event.target.value })}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Choice
                label="Service / roof type"
                value={form.service}
                onChange={(value) => setForm({ ...form, service: value })}
                options={[
                  { value: NO_SERVICE, label: "Not specified" },
                  ...SERVICE_OPTIONS.map((service) => ({ value: service, label: service })),
                ]}
              />
              <Choice
                label="Source"
                value={form.source}
                onChange={(value) =>
                  setForm({
                    ...form,
                    source: MANUAL_LEAD_SOURCES.includes(value as ManualLeadSource)
                      ? (value as ManualLeadSource)
                      : "other",
                  })
                }
                options={MANUAL_LEAD_SOURCES.map((source) => ({
                  value: source,
                  label: MANUAL_LEAD_SOURCE_LABELS[source],
                }))}
              />
            </div>
            <Field label="Notes">
              <Textarea
                maxLength={4000}
                value={form.notes}
                onChange={(event) => setForm({ ...form, notes: event.target.value })}
              />
            </Field>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm">
              <Checkbox
                checked={form.startMeasurement}
                onCheckedChange={(checked) =>
                  setForm({ ...form, startMeasurement: checked === true })
                }
                aria-label="Start the roof measurement now"
              />
              <span>
                <span className="block font-semibold text-foreground">
                  Start the roof measurement now
                </span>
                <span className="mt-0.5 block text-muted-foreground">
                  Creates the roof report request so the measurement can finish automatically.
                </span>
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Adding…" : "Add lead"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
