import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Plus, Pencil, Users, MapPin, Phone, Mail, Trash2 } from "lucide-react";
import { toast } from "sonner";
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
import { saveCustomer, deleteCustomer } from "@/lib/customers.functions";
import { stageOf, PIPELINE_LABELS } from "@/lib/crm-foundation";
import { customersQuery, propertiesQuery } from "./foundation-data";
import { jobsQuery, invoicesQuery } from "./operations-data";
import { roofOrdersQuery } from "./roof-orders-data";
import { Field, Choice, SectionHeading, Empty } from "./CrmControls";
import type { Lead } from "./data";
const blank = {
  name: "",
  phone: "",
  email: "",
  billing_address: "",
  property_address: "",
  customer_type: "residential" as "residential" | "commercial" | "property_manager",
  notes: "",
};
export function Customers({ leads, onOpen }: { leads: Lead[]; onOpen: (lead: Lead) => void }) {
  const customers = useQuery(customersQuery),
    properties = useQuery(propertiesQuery),
    jobs = useQuery(jobsQuery),
    invoices = useQuery(invoicesQuery),
    reportOrders = useQuery(roofOrdersQuery),
    qc = useQueryClient();
  const save = useServerFn(saveCustomer);
  const remove = useServerFn(deleteCustomer);
  const [search, setSearch] = useState(""),
    [editing, setEditing] = useState(false),
    [id, setId] = useState<string | null>(null),
    [form, setForm] = useState(blank),
    [busy, setBusy] = useState(false),
    [swipedCustomerId, setSwipedCustomerId] = useState<string | null>(null),
    [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null),
    [deleting, setDeleting] = useState(false);
  const touchStartX = useRef<number | null>(null);
  const visible = (customers.data ?? []).filter((c) =>
    `${c.name} ${c.phone} ${c.email}`.toLowerCase().includes(search.toLowerCase()),
  );
  async function submit() {
    setBusy(true);
    try {
      await save({ data: { ...form, ...(id ? { id } : {}) } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["crm-customers"] }),
        qc.invalidateQueries({ queryKey: ["crm-properties"] }),
        qc.invalidateQueries({ queryKey: ["leads"] }),
      ]);
      setEditing(false);
      toast.success("Customer saved");
    } catch {
      toast.error("Could not save customer");
    } finally {
      setBusy(false);
    }
  }
  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await remove({ data: { id: pendingDelete.id } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["crm-customers"] }),
        qc.invalidateQueries({ queryKey: ["leads"] }),
      ]);
      setSwipedCustomerId(null);
      setPendingDelete(null);
      toast.success("Customer deleted. The original lead record was preserved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete customer");
    } finally {
      setDeleting(false);
    }
  }
  return (
    <div>
      <SectionHeading
        title="Customers"
        action={
          <Button
            onClick={() => {
              setId(null);
              setForm(blank);
              setEditing(true);
            }}
          >
            <Plus /> New customer
          </Button>
        }
      />
      <Input
        aria-label="Search customers"
        placeholder="Search name, phone or email"
        className="mb-6 max-w-lg"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {customers.error && <p className="text-destructive">Customers could not load.</p>}
      {customers.isLoading && <p className="mb-4 text-muted-foreground">Loading customers…</p>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {visible.map((c) => {
          const lead = leads.find((l) => l.id === c.source_lead_id);
          const propertyCount = properties.data?.filter((p) => p.customer_id === c.id).length ?? 0;
          const jobCount = c.source_lead_id
            ? (jobs.data?.filter((j) => j.lead_id === c.source_lead_id).length ?? 0)
            : 0;
          const invoiceCount = c.source_lead_id
            ? (invoices.data?.filter((i) => i.lead_id === c.source_lead_id).length ?? 0)
            : 0;
          const reportCount = reportOrders.data?.filter((o) => o.customer_id === c.id).length ?? 0;
          // Counts come from four separate queries; while any of them
          // is still loading — or after one failed — the card must not
          // state a confident "0 properties / no jobs".
          const countsFailed = !!(
            properties.error ||
            jobs.error ||
            invoices.error ||
            reportOrders.error
          );
          const countsLoading =
            properties.isLoading || jobs.isLoading || invoices.isLoading || reportOrders.isLoading;
          const history = [
            lead ? `Lead stage: ${PIPELINE_LABELS[stageOf(lead)]}` : "No linked lead",
            ...(countsFailed
              ? ["History counts unavailable"]
              : countsLoading
                ? []
                : [
                    ...(jobCount ? [`${jobCount} job${jobCount === 1 ? "" : "s"}`] : []),
                    ...(invoiceCount
                      ? [`${invoiceCount} invoice${invoiceCount === 1 ? "" : "s"}`]
                      : []),
                    ...(reportCount
                      ? [`${reportCount} roof report${reportCount === 1 ? "" : "s"}`]
                      : []),
                  ]),
          ];
          return (
            <div
              key={c.id}
              className="relative min-w-0 overflow-hidden rounded-lg border border-border bg-destructive/10"
              onTouchStart={(event) => {
                touchStartX.current = event.touches[0]?.clientX ?? null;
              }}
              onTouchEnd={(event) => {
                const start = touchStartX.current;
                touchStartX.current = null;
                if (start === null) return;
                const end = event.changedTouches[0]?.clientX;
                if (end === undefined) return;
                const delta = end - start;
                if (delta < -55) setSwipedCustomerId(c.id);
                else if (delta > 55) setSwipedCustomerId(null);
              }}
              onTouchCancel={() => {
                touchStartX.current = null;
              }}
            >
              <div className="absolute inset-y-0 right-0 flex w-24 items-center justify-center">
                <Button
                  variant="destructive"
                  size="icon"
                  aria-label={`Delete customer ${c.name}`}
                  title="Delete customer"
                  onClick={() => setPendingDelete({ id: c.id, name: c.name })}
                >
                  <Trash2 />
                </Button>
              </div>
              <article
                className="relative min-w-0 rounded-lg border border-border bg-card p-5 transition-transform duration-200 ease-out"
                style={{
                  transform: swipedCustomerId === c.id ? "translateX(-6rem)" : "translateX(0)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <Users className="size-5 text-primary" />
                  <div className="flex gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Delete customer"
                      aria-label={`Delete ${c.name}`}
                      onClick={() => setPendingDelete({ id: c.id, name: c.name })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Edit customer"
                      aria-label={`Edit ${c.name}`}
                      onClick={() => {
                        setId(c.id);
                        setForm({
                          name: c.name,
                          phone: c.phone,
                          email: c.email,
                          billing_address: c.billing_address,
                          property_address: "",
                          customer_type:
                            c.customer_type === "commercial"
                              ? "commercial"
                              : c.customer_type === "property_manager"
                                ? "property_manager"
                                : "residential",
                          notes: c.notes,
                        });
                        setEditing(true);
                      }}
                    >
                      <Pencil className="size-4" />
                    </Button>
                  </div>
                </div>
                <h3 className="mt-2 break-words text-lg font-bold">{c.name}</h3>
                <p className="mb-4 text-xs capitalize text-muted-foreground">
                  {c.customer_type.replaceAll("_", " ")}
                </p>
                <div className="grid gap-2 text-sm">
                  {c.phone && (
                    <a className="flex items-center gap-2 text-primary" href={`tel:${c.phone}`}>
                      <Phone className="size-4" />
                      {c.phone}
                    </a>
                  )}
                  {c.email && (
                    <a
                      className="flex items-center gap-2 break-all text-primary"
                      href={`mailto:${c.email}`}
                    >
                      <Mail className="size-4" />
                      {c.email}
                    </a>
                  )}
                  <p className="flex items-center gap-2 text-muted-foreground">
                    <MapPin className="size-4" />
                    {properties.error
                      ? "Properties could not load"
                      : properties.isLoading
                        ? "Loading properties…"
                        : `${propertyCount} properties`}
                  </p>
                  <p className="text-xs text-muted-foreground">{history.join(" · ")}</p>
                </div>
                {lead && (
                  <Button className="mt-5 w-full" variant="outline" onClick={() => onOpen(lead)}>
                    Customer activity & documents
                  </Button>
                )}
              </article>
            </div>
          );
        })}
      </div>
      {!customers.isLoading && !visible.length && <Empty>No matching customers.</Empty>}
      <Dialog
        open={!!pendingDelete}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this customer?</DialogTitle>
            <DialogDescription>
              This will remove the CRM customer record for {pendingDelete?.name ?? "this customer"}.
              The original lead record is preserved. Customers with linked properties or roof
              measurement reports cannot be deleted until those records are reassigned or removed.
              This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={deleting} onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>
              <Trash2 /> {deleting ? "Deleting…" : "Delete customer"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{id ? "Edit customer" : "New customer"}</DialogTitle>
            <DialogDescription>
              Contact details and type for this customer record.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {(["name", "phone", "email", "billing_address"] as const).map((k) => (
              <Field
                key={k}
                label={
                  k === "billing_address" ? "Billing address" : k[0]?.toUpperCase() + k.slice(1)
                }
              >
                <Input
                  required={k === "name"}
                  type={k === "email" ? "email" : "text"}
                  value={form[k]}
                  onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                />
              </Field>
            ))}
            {!id && (
              <Field label="Property address (optional)">
                <Input
                  maxLength={250}
                  autoComplete="street-address"
                  placeholder="Full street address"
                  value={form.property_address}
                  onChange={(e) => setForm({ ...form, property_address: e.target.value })}
                />
                <span className="text-xs font-normal text-muted-foreground">
                  Adds the property to this customer record so a roof measurement can start from it.
                </span>
              </Field>
            )}
            <Choice
              label="Customer type"
              value={form.customer_type}
              onChange={(v) =>
                setForm({
                  ...form,
                  customer_type:
                    v === "commercial"
                      ? "commercial"
                      : v === "property_manager"
                        ? "property_manager"
                        : "residential",
                })
              }
              options={[
                { value: "residential", label: "Residential" },
                { value: "commercial", label: "Commercial" },
                { value: "property_manager", label: "Property manager" },
              ]}
            />
            <Field label="Private customer notes">
              <Textarea
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </Field>
            <Button disabled={busy} type="submit">
              {busy ? "Saving…" : "Save customer"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
