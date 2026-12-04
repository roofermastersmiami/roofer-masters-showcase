import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, MapPin, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { propertySchema } from "@/lib/crm-foundation";
import { customersQuery, propertiesQuery } from "./foundation-data";
import { Field, Choice, SectionHeading, Empty } from "./CrmControls";
import { RoofReports } from "./RoofReports";
import { useCrm } from "./CrmContext";
import { SwipeToDelete } from "./SwipeToDelete";
import { DeletePropertyDialog } from "./DeleteRecord";
export function Properties() {
  const { openRoofMeasurements } = useCrm();
  const customers = useQuery(customersQuery),
    properties = useQuery(propertiesQuery),
    qc = useQueryClient();
  const [edit, setEdit] = useState(false),
    [id, setId] = useState<string | null>(null),
    [filter, setFilter] = useState("all"),
    [busy, setBusy] = useState(false),
    [pendingDelete, setPendingDelete] = useState<{
      id: string;
      label: string;
      address: string;
    } | null>(null),
    [reportProperty, setReportProperty] = useState<{ customer_id: string; address: string } | null>(
      null,
    );
  const [form, setForm] = useState({
    customer_id: "",
    label: "Primary property",
    address: "",
    notes: "",
  });
  async function save() {
    const parsed = propertySchema.safeParse(form);
    if (!parsed.success) {
      toast.error("Choose a customer and enter a property address");
      return;
    }
    // A property belongs to the same company as its customer.
    const companyId = customers.data?.find((c) => c.id === parsed.data.customer_id)?.company_id;
    if (!id && !companyId) {
      toast.error("Could not verify customer company");
      return;
    }
    setBusy(true);
    try {
      const result = id
        ? await supabase.from("crm_properties").update(parsed.data).eq("id", id)
        : await supabase
            .from("crm_properties")
            .insert({ ...parsed.data, company_id: companyId ?? "" });
      if (result.error) throw result.error;
      await qc.invalidateQueries({ queryKey: ["crm-properties"] });
      setEdit(false);
      toast.success("Property saved");
    } catch {
      toast.error("Could not save property");
    } finally {
      setBusy(false);
    }
  }
  const rows = (properties.data ?? []).filter((p) => filter === "all" || p.customer_id === filter);
  if (reportProperty)
    return (
      <div>
        <Button className="mb-5" variant="outline" onClick={() => setReportProperty(null)}>
          Back to properties
        </Button>
        <RoofReports onOpenMeasurement={openRoofMeasurements} />
      </div>
    );
  return (
    <div>
      <SectionHeading
        title="Properties"
        action={
          <Button
            onClick={() => {
              setId(null);
              setForm({ customer_id: "", label: "Primary property", address: "", notes: "" });
              setEdit(true);
            }}
          >
            <Plus /> Add property
          </Button>
        }
      />
      <div className="mb-6 max-w-md">
        <Choice
          label="Customer"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All customers" },
            ...(customers.data ?? []).map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </div>
      {properties.error && <p className="text-destructive">Properties could not load.</p>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((p) => (
          <SwipeToDelete
            key={p.id}
            className="rounded-lg"
            action={
              <Button
                variant="destructive"
                size="icon"
                aria-label={`Delete property ${p.address}`}
                title="Delete property"
                onClick={() => setPendingDelete(p)}
              >
                <Trash2 />
              </Button>
            }
          >
            <article className="h-full rounded-lg border border-border bg-card p-5">
              <div className="flex items-center gap-1">
                <MapPin className="mr-auto size-5 text-primary" />
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  title="Delete property"
                  aria-label={`Delete property ${p.address}`}
                  onClick={() => setPendingDelete(p)}
                >
                  <Trash2 className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  title="Edit property"
                  aria-label={`Edit ${p.label}`}
                  onClick={() => {
                    setId(p.id);
                    setForm({
                      customer_id: p.customer_id,
                      label: p.label,
                      address: p.address,
                      notes: p.notes,
                    });
                    setEdit(true);
                  }}
                >
                  <Pencil className="size-4" />
                </Button>
              </div>
              <h3 className="mt-3 text-lg font-bold">{p.label}</h3>
              <p className="mt-2 break-words text-sm">{p.address}</p>
              <p className="mt-3 text-sm text-muted-foreground">
                {customers.data?.find((c) => c.id === p.customer_id)?.name ?? "Customer"}
              </p>
              <Button
                className="mt-4 w-full"
                variant="outline"
                onClick={() =>
                  setReportProperty({ customer_id: p.customer_id, address: p.address })
                }
              >
                Create roof report
              </Button>
            </article>
          </SwipeToDelete>
        ))}
      </div>
      {!properties.isLoading && !rows.length && <Empty>No properties yet.</Empty>}
      <DeletePropertyDialog property={pendingDelete} onClose={() => setPendingDelete(null)} />
      <Dialog open={edit} onOpenChange={setEdit}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{id ? "Edit property" : "Add property"}</DialogTitle>
            <DialogDescription>Private customer property</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Choice
              label="Customer"
              value={form.customer_id || "none"}
              onChange={(v) => setForm({ ...form, customer_id: v === "none" ? "" : v })}
              options={[
                { value: "none", label: "Choose customer" },
                ...(customers.data ?? []).map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
            <Field label="Property name">
              <Input
                required
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
              />
            </Field>
            <Field label="Property address">
              <Input
                required
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </Field>
            <Field label="Private property notes">
              <Textarea
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </Field>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save property"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
