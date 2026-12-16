import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Check,
  CloudLightning,
  Copy,
  Mail,
  MapPin,
  MessageSquareText,
  RefreshCw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  buildStormCheckInMessage,
  parseStormZips,
  selectStormTargets,
  stormFollowupActivityBody,
  stormMailtoHref,
  stormSmsHref,
  STORM_FOLLOWUP_ACTIVITY_KIND,
  type StormTarget,
} from "@/lib/storm-followups";
import { companyIdentityQuery } from "@/lib/company-identity";
import { customersQuery, propertiesQuery } from "./foundation-data";
import { Field, SectionHeading, Empty } from "./CrmControls";
import { StormMode } from "./StormMode";
import { sendStormBulkCheckIn } from "@/lib/storm-email.functions";
import {
  coordinatesFromDrawingGeometry,
  zipOfAddress,
  type StormModePerson,
} from "@/lib/storm-mode";
import type { Lead } from "./data";

// crm_storm_events / crm_storm_followups arrive with migration 0096;
// the generated Supabase types pick them up when the migration is
// applied and types are regenerated. Until then these reads/writes go
// through the same scoped untyped handle the review request uses for
// its 0094 columns.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

type StormEventRow = {
  id: string;
  company_id: string;
  name: string;
  storm_date: string;
  zips: string[];
  created_at: string;
};

type StormFollowupRow = {
  id: string;
  company_id: string;
  storm_event_id: string;
  customer_id: string | null;
  lead_id: string | null;
  status: "pending" | "sent" | "dismissed";
  channel: string;
  sent_at: string | null;
  created_at: string;
};

const stormEventsQuery = {
  queryKey: ["crm-storm-events"] as const,
  queryFn: async (): Promise<StormEventRow[]> => {
    const { data, error } = await db
      .from("crm_storm_events")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []) as StormEventRow[];
  },
};

type DrawingRow = { property_id: string; geometry: unknown };
type InvoiceValueRow = {
  lead_id: string | null;
  property_id: string | null;
  total_cents: number;
  status: string;
};

/** Roof drawings carry the only coordinates the CRM stores (geo_reference per property). */
const drawingsQuery = {
  queryKey: ["roof-drawings-storm-mode"] as const,
  queryFn: async (): Promise<DrawingRow[]> => {
    const { data, error } = await db
      .from("roof_drawings")
      .select("property_id, geometry")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []) as DrawingRow[];
  },
};

/** Invoice totals are a person's recorded value for canvassing order. */
const invoiceValuesQuery = {
  queryKey: ["crm-invoice-values-storm-mode"] as const,
  queryFn: async (): Promise<InvoiceValueRow[]> => {
    const { data, error } = await db
      .from("crm_invoices")
      .select("lead_id, property_id, total_cents, status");
    if (error) throw error;
    return (data ?? []) as InvoiceValueRow[];
  },
};

const stormFollowupsQuery = {
  queryKey: ["crm-storm-followups"] as const,
  queryFn: async (): Promise<StormFollowupRow[]> => {
    const { data, error } = await db
      .from("crm_storm_followups")
      .select("*")
      .order("created_at", { ascending: true });
    if (error) throw error;
    return (data ?? []) as StormFollowupRow[];
  },
};

/**
 * Storm follow-ups (CRM improvement #6). The owner defines the storm
 * — name, date, the ZIP codes it hit — and the CRM flags, from its
 * own records, the past customers and old leads in those ZIPs
 * (src/lib/storm-followups.ts has the targeting rules). Each flagged
 * person gets a ready-made roof-check message; the send buttons open
 * the owner's own text / email app with it prefilled — the CRM has
 * no verified sending service, so nothing here claims a delivery —
 * and "Mark as sent" stamps the follow-up so the same person is
 * never flagged or asked twice for the same storm.
 */
export function StormFollowUps({
  leads,
  onOpenLead,
}: {
  leads: Lead[];
  onOpenLead: (lead: Lead) => void;
}) {
  const qc = useQueryClient();
  const customers = useQuery(customersQuery);
  const properties = useQuery(propertiesQuery);
  const events = useQuery(stormEventsQuery);
  const followups = useQuery(stormFollowupsQuery);
  const drawings = useQuery(drawingsQuery);
  const invoiceValues = useQuery(invoiceValuesQuery);
  const bulkCheckIn = useServerFn(sendStormBulkCheckIn);
  const [stormModeId, setStormModeId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [zipsText, setZipsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [channel, setChannel] = useState<string | null>(null);

  const companyId =
    customers.data?.[0]?.company_id ?? leads[0]?.company_id ?? events.data?.[0]?.company_id ?? null;

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["crm-storm-events"] }),
      qc.invalidateQueries({ queryKey: ["crm-storm-followups"] }),
    ]);
  }

  /** Insert one follow-up row per target; a duplicate for this storm is skipped, never an error. */
  async function insertTargets(eventId: string, targets: StormTarget[]) {
    let inserted = 0;
    for (const target of targets) {
      const { error } = await db.from("crm_storm_followups").insert({
        company_id: companyId,
        storm_event_id: eventId,
        customer_id: target.customerId,
        lead_id: target.leadId,
        status: "pending",
      });
      // 23505 = the (storm, person) unique indexes doing their job.
      if (!error || (error as { code?: string }).code === "23505") {
        if (!error) inserted += 1;
        continue;
      }
      throw error;
    }
    return inserted;
  }

  function targetsFor(zips: string[], eventId: string | null): StormTarget[] {
    if (!companyId) return [];
    return selectStormTargets({
      companyId,
      zips,
      customers: customers.data ?? [],
      properties: properties.data ?? [],
      leads,
      alreadyFlagged: eventId
        ? (followups.data ?? []).filter((f) => f.storm_event_id === eventId)
        : [],
    });
  }

  async function createStorm() {
    const stormName = name.trim();
    const zips = parseStormZips(zipsText);
    if (!stormName) {
      toast.error("Give the storm a name");
      return;
    }
    if (!date) {
      toast.error("Pick the date the storm passed");
      return;
    }
    if (!zips.length) {
      toast.error("Add at least one 5-digit ZIP code the storm hit");
      return;
    }
    if (!companyId) {
      toast.error("Your company could not be verified");
      return;
    }
    setBusy(true);
    try {
      const { data, error } = await db
        .from("crm_storm_events")
        .insert({ company_id: companyId, name: stormName, storm_date: date, zips })
        .select("id")
        .single();
      if (error) throw error;
      const targets = targetsFor(zips, null);
      const inserted = await insertTargets(data.id as string, targets);
      await refresh();
      setAdding(false);
      setName("");
      setZipsText("");
      toast.success(
        inserted
          ? `Storm saved — ${inserted} ${inserted === 1 ? "person" : "people"} flagged for a roof check`
          : "Storm saved — nobody in your records is in those ZIPs yet",
      );
    } catch {
      toast.error("Could not save the storm");
    } finally {
      setBusy(false);
    }
  }

  async function rescan(event: StormEventRow) {
    setBusy(true);
    try {
      const targets = targetsFor(event.zips, event.id);
      const inserted = await insertTargets(event.id, targets);
      await refresh();
      toast.success(
        inserted
          ? `${inserted} more ${inserted === 1 ? "person" : "people"} flagged for ${event.name}`
          : `No new people in ${event.name}'s ZIPs`,
      );
    } catch {
      toast.error("Could not re-check the storm's ZIPs");
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(
    row: StormFollowupRow,
    status: "sent" | "dismissed",
    event: StormEventRow,
  ) {
    setBusy(true);
    try {
      const patch =
        status === "sent"
          ? { status, sent_at: new Date().toISOString(), channel: channel ?? "a message" }
          : { status };
      const { error } = await db.from("crm_storm_followups").update(patch).eq("id", row.id);
      if (error) throw error;
      if (status === "sent" && row.lead_id) {
        const person = displayFor(row);
        try {
          await db.from("crm_activity").insert({
            lead_id: row.lead_id,
            company_id: row.company_id,
            kind: STORM_FOLLOWUP_ACTIVITY_KIND,
            body: stormFollowupActivityBody(event.name, person.name),
          });
        } catch {
          // Best-effort — the follow-up stamp above is the record.
        }
      }
      await refresh();
      setSelectedId(null);
      toast.success(status === "sent" ? "Check-in marked as sent" : "Follow-up dismissed");
    } catch {
      toast.error("Could not update the follow-up");
    } finally {
      setBusy(false);
    }
  }

  /** Resolve a flagged row back to a displayable person from the loaded records. */
  function displayFor(row: StormFollowupRow): StormTarget {
    if (row.customer_id) {
      const customer = (customers.data ?? []).find((c) => c.id === row.customer_id);
      const property = (properties.data ?? []).find(
        (p) => p.customer_id === row.customer_id && p.company_id === row.company_id,
      );
      return {
        kind: "customer",
        customerId: row.customer_id,
        leadId: row.lead_id,
        name: customer?.name ?? "A past customer",
        phone: customer?.phone ?? "",
        email: customer?.email ?? "",
        address: property?.address ?? "",
        zip: "",
      };
    }
    const lead = leads.find((l) => l.id === row.lead_id);
    return {
      kind: "lead",
      customerId: null,
      leadId: row.lead_id,
      name: lead?.name ?? "A lead",
      phone: lead?.phone ?? "",
      email: lead?.email ?? "",
      address: lead?.address ?? "",
      zip: "",
    };
  }

  /**
   * Storm Mode people for one event: the flagged rows resolved to a
   * person plus — only where the CRM actually holds them — the
   * coordinates from a roof drawing on one of their properties and
   * the recorded invoice total. No coordinates are invented: a
   * person without a drawing gets lat/lon null and is canvassed by
   * ZIP (src/lib/storm-mode.ts documents the ordering rule).
   */
  function peopleFor(event: StormEventRow, rows: StormFollowupRow[]): StormModePerson[] {
    return rows.map((row) => {
      const person = displayFor(row);
      const customerProperties = row.customer_id
        ? (properties.data ?? []).filter((p) => p.customer_id === row.customer_id)
        : [];
      const inArea =
        customerProperties.find((p) => event.zips.includes(zipOfAddress(p.address))) ??
        customerProperties[0];
      let coords: { lat: number; lon: number } | null = null;
      for (const property of customerProperties) {
        const drawing = (drawings.data ?? []).find((d) => d.property_id === property.id);
        coords = drawing ? coordinatesFromDrawingGeometry(drawing.geometry) : null;
        if (coords) break;
      }
      const leadIds = new Set([row.lead_id, person.leadId].filter(Boolean) as string[]);
      const propertyIds = new Set(customerProperties.map((p) => p.id));
      const valueCents = (invoiceValues.data ?? [])
        .filter(
          (inv) =>
            inv.status !== "void" &&
            ((inv.lead_id && leadIds.has(inv.lead_id)) ||
              (inv.property_id && propertyIds.has(inv.property_id))),
        )
        .reduce((sum, inv) => sum + (inv.total_cents ?? 0), 0);
      return {
        followupId: row.id,
        kind: row.customer_id ? ("customer" as const) : ("lead" as const),
        name: person.name,
        email: person.email,
        address: inArea?.address ?? person.address,
        zip: zipOfAddress(inArea?.address ?? person.address),
        status: row.status,
        lat: coords?.lat ?? null,
        lon: coords?.lon ?? null,
        valueCents,
      };
    });
  }

  /**
   * One tap → the SMTP-gated bulk check-in. Honest outcomes: when
   * the server email isn't configured the summary comes back with
   * sent 0 / skipped N and we say exactly that — the follow-ups
   * stay pending and nothing claims a delivery.
   */
  async function bulkEmail(event: StormEventRow) {
    setBusy(true);
    try {
      const result = await bulkCheckIn({ data: { storm_event_id: event.id } });
      await refresh();
      if (!result.smtpConfigured) {
        toast.warning(
          `Email isn't set up on the server yet — ${result.skipped} check-in${result.skipped === 1 ? " was" : "s were"} recorded as not sent and ${result.skipped === 1 ? "stays" : "stay"} pending.`,
        );
      } else if (result.sent > 0) {
        toast.success(
          `${result.sent} storm check-in${result.sent === 1 ? "" : "s"} emailed${result.failed ? `, ${result.failed} failed` : ""}.`,
        );
      } else if (result.failed > 0) {
        toast.error(
          `${result.failed} check-in${result.failed === 1 ? "" : "s"} could not be sent.`,
        );
      } else {
        toast.success("No pending check-ins with an email address for this storm.");
      }
    } catch {
      toast.error("Could not run the bulk check-in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-10 border-t border-border pt-6" aria-label="Storm follow-ups">
      <SectionHeading
        title="Storm follow-ups"
        action={
          <Button onClick={() => setAdding(!adding)}>
            <CloudLightning /> New storm
          </Button>
        }
      />
      <p className="mb-5 max-w-2xl text-sm text-muted-foreground">
        When a storm passes, tell the CRM its name and the ZIP codes it hit. It flags your past
        customers and old leads in those ZIPs — the people who already know your work — each with a
        roof-check message ready to send from your own phone or email.
      </p>
      {adding && (
        <form
          className="mb-6 grid gap-4 border-y border-border py-5 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void createStorm();
          }}
        >
          <Field label="Storm name">
            <Input
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Hurricane Milton"
            />
          </Field>
          <Field label="Date it passed">
            <Input required type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="ZIP codes it hit">
            <Input
              required
              value={zipsText}
              onChange={(e) => setZipsText(e.target.value)}
              placeholder="33177, 33165, 33033"
            />
          </Field>
          <Button type="submit" className="self-end" disabled={busy}>
            Save storm & flag people
          </Button>
        </form>
      )}
      {events.error && <p className="text-destructive">Could not load storms.</p>}
      {events.isLoading ? (
        <p>Loading storms…</p>
      ) : !(events.data ?? []).length ? (
        <Empty>No storms recorded yet. After the next one passes, add it here.</Empty>
      ) : (
        <div className="grid gap-8">
          {(events.data ?? []).map((event) => {
            const rows = (followups.data ?? []).filter((f) => f.storm_event_id === event.id);
            const pending = rows.filter((r) => r.status === "pending");
            const sent = rows.filter((r) => r.status === "sent");
            return (
              <div key={event.id}>
                <div className="mb-2 flex flex-wrap items-center gap-3">
                  <h4 className="font-bold">{event.name}</h4>
                  <span className="text-sm text-muted-foreground">
                    {new Date(`${event.storm_date}T12:00:00`).toLocaleDateString()} · ZIPs{" "}
                    {event.zips.join(", ")} · {pending.length} to check in, {sent.length} sent
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void rescan(event)}
                  >
                    <RefreshCw /> Find anyone new
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setStormModeId(stormModeId === event.id ? null : event.id)}
                  >
                    <MapPin /> {stormModeId === event.id ? "Hide Storm Mode" : "Storm Mode"}
                  </Button>
                </div>
                {stormModeId === event.id && (
                  <StormMode
                    stormName={event.name}
                    people={peopleFor(event, rows)}
                    busy={busy}
                    onBulkEmail={() => void bulkEmail(event)}
                  />
                )}
                {!rows.length ? (
                  <p className="text-sm text-muted-foreground">
                    Nobody in your records is in those ZIPs.
                  </p>
                ) : (
                  <div className="divide-y divide-border border-y border-border">
                    {rows.map((row) => {
                      const person = displayFor(row);
                      const lead = row.lead_id
                        ? leads.find((l) => l.id === row.lead_id)
                        : undefined;
                      const selected = selectedId === row.id;
                      return (
                        <div key={row.id} className="py-3">
                          <div className="flex flex-wrap items-center gap-3">
                            <CloudLightning className="size-5 shrink-0 text-primary" />
                            <div className="min-w-0 flex-1">
                              <p className="break-words font-semibold">
                                {person.name}{" "}
                                <span className="text-xs font-normal text-muted-foreground">
                                  {row.customer_id ? "Past customer" : "Lead"}
                                </span>
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {person.address || "No address on file"}
                              </p>
                            </div>
                            {row.status === "sent" ? (
                              <p className="flex items-center gap-1 text-sm text-muted-foreground">
                                <Check className="size-4 text-primary" /> Sent{" "}
                                {row.sent_at ? new Date(row.sent_at).toLocaleDateString() : ""} via{" "}
                                {row.channel || "a message"}
                              </p>
                            ) : row.status === "dismissed" ? (
                              <p className="text-sm text-muted-foreground">Dismissed</p>
                            ) : (
                              <div className="flex flex-wrap gap-2">
                                {lead && (
                                  <Button
                                    variant="link"
                                    className="h-auto p-0 text-xs"
                                    onClick={() => onOpenLead(lead)}
                                  >
                                    Open lead
                                  </Button>
                                )}
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setSelectedId(selected ? null : row.id);
                                    setChannel(null);
                                  }}
                                >
                                  {selected ? "Hide message" : "Write check-in"}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void setStatus(row, "dismissed", event)}
                                >
                                  <X /> Dismiss
                                </Button>
                              </div>
                            )}
                          </div>
                          {selected && row.status === "pending" && (
                            <CheckInPanel
                              person={person}
                              stormName={event.name}
                              companyId={row.company_id}
                              busy={busy}
                              onChannel={setChannel}
                              onMarkSent={() => void setStatus(row, "sent", event)}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function CheckInPanel({
  person,
  stormName,
  companyId,
  busy,
  onChannel,
  onMarkSent,
}: {
  person: StormTarget;
  stormName: string;
  companyId: string;
  busy: boolean;
  onChannel: (label: string) => void;
  onMarkSent: () => void;
}) {
  const company = useQuery(companyIdentityQuery(companyId));
  let message: ReturnType<typeof buildStormCheckInMessage> | null = null;
  try {
    message = buildStormCheckInMessage({
      customerName: person.name,
      stormName,
      ...(company.data?.name ? { companyName: company.data.name } : {}),
      ...(company.data?.phone ? { companyPhone: company.data.phone } : {}),
    });
  } catch {
    message = null;
  }
  if (!message) {
    return (
      <p className="mt-3 text-sm text-destructive">
        The check-in message could not be prepared for this storm&apos;s name — rename the storm and
        try again.
      </p>
    );
  }
  const hasPhone = Boolean(person.phone.trim());
  const hasEmail = Boolean(person.email.trim());
  return (
    <div className="mt-3 grid gap-3">
      <blockquote className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">
        {message.body}
      </blockquote>
      <div className="flex flex-wrap gap-2">
        {hasPhone && (
          <Button size="sm" variant="outline" asChild onClick={() => onChannel("text message")}>
            <a href={stormSmsHref(person.phone, message.body)}>
              <MessageSquareText /> Text message
            </a>
          </Button>
        )}
        {hasEmail && (
          <Button size="sm" variant="outline" asChild onClick={() => onChannel("email")}>
            <a href={stormMailtoHref(person.email, message)}>
              <Mail /> Email draft
            </a>
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(message.body);
              onChannel("a copied message");
              toast.success("Message copied — paste it anywhere");
            } catch {
              toast.error("Could not copy the message");
            }
          }}
        >
          <Copy /> Copy message
        </Button>
      </div>
      {!hasPhone && !hasEmail && (
        <p className="text-sm text-destructive">
          This person has no phone or email on file — add one to send the check-in.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={onMarkSent}>
          <Check /> Mark as sent
        </Button>
        <p className="text-xs text-muted-foreground">
          Mark it once you have sent it — they will not be flagged again for this storm.
        </p>
      </div>
    </div>
  );
}
