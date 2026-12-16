import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Plus,
  Receipt,
  Download,
  Copy,
  Mail,
  Ban,
  CreditCard,
  X,
  Link2,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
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
import { PaymentTestModeBanner } from "@/components/PaymentTestModeBanner";
import { createInvoice, changeInvoiceStatus } from "@/lib/invoices.functions";
import {
  docText,
  parseDocumentLanguage,
  whatsappInvoiceLine,
  type DocumentLanguage,
} from "@/lib/document-language";
import { companyIdentityQuery } from "@/lib/company-identity";
import { cancelInvoiceCheckout } from "@/lib/invoice-payments.functions";
import { getStripeEnvironment } from "@/lib/stripe";
import {
  money,
  invoiceTotals,
  dollarsToCents,
  invoiceState,
  itemSchema,
  type InvoiceItem,
} from "@/lib/crm-schema";
import {
  invoicesQuery,
  paymentsQuery,
  installmentsQuery,
  refundsQuery,
  type Invoice,
} from "./operations-data";
import { sendInvoiceByEmail } from "@/lib/invoice-email.functions";
import { refundInvoicePayment } from "@/lib/invoice-refund.functions";
import { refundableRemainingCents } from "@/lib/invoice-refunds";
import { recordTapToPayPayment } from "@/lib/invoice-tap.functions";
import { setInvoiceInstallments } from "@/lib/invoice-installments.functions";
import {
  DEFAULT_DRAW_SCHEDULE,
  computeInstallmentAmounts,
  installmentStatus,
  type InstallmentInput,
} from "@/lib/invoice-installments";
import { proposalsQuery } from "./proposal-data";
import { downloadPdf } from "./proposal-data";
import { CustomerSelect, Field, NumberField, Choice, Empty, SectionHeading } from "./CrmControls";
import type { Lead } from "./data";

export function Invoices({ leads }: { leads: Lead[] }) {
  const invoices = useQuery(invoicesQuery);
  const [create, setCreate] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const rows = invoices.data ?? [];
  const invoice = rows.find((i) => i.id === selected);
  const visible = rows.filter(
    (i) =>
      (filter === "all" || invoiceState(i) === filter) &&
      `${i.number} ${i.title} ${i.customer_name}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div className="space-y-5">
      <PaymentTestModeBanner />
      <SectionHeading
        title="Invoices & payments"
        action={
          <Button onClick={() => setCreate(true)}>
            <Plus /> New invoice
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          [
            "Invoiced",
            rows.filter((i) => i.status === "issued").reduce((n, i) => n + i.total_cents, 0),
          ],
          ["Collected", rows.reduce((n, i) => n + i.paid_cents, 0)],
          [
            "Outstanding",
            rows
              .filter((i) => i.status === "issued")
              .reduce((n, i) => n + i.total_cents - i.paid_cents, 0),
          ],
        ].map(([label, amount]) => (
          <div key={String(label)} className="border-l-2 border-primary px-4 py-2">
            <p className="text-xs uppercase text-muted-foreground">{label}</p>
            <p className="text-2xl font-bold text-foreground">{money(Number(amount))}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            aria-label="Search invoices"
            className="pl-9"
            placeholder="Search invoices or customers"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Choice
          label="Invoice status"
          value={filter}
          onChange={setFilter}
          options={["all", "draft", "unpaid", "partial", "overdue", "paid", "void"].map((s) => ({
            value: s,
            label: s[0]?.toUpperCase() + s.slice(1),
          }))}
        />
      </div>
      {invoices.error && <p className="text-destructive">Could not load invoices.</p>}
      {invoices.isLoading ? (
        <p>Loading invoices…</p>
      ) : !visible.length ? (
        <Empty>No invoices found.</Empty>
      ) : (
        <div className="divide-y divide-border border-y border-border">
          {visible.map((i) => (
            <div key={i.id} className="flex flex-wrap items-center gap-4 py-4">
              <Receipt className="size-5 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="break-words font-semibold text-foreground">
                  RM-{i.number} · {i.customer_name}
                </p>
                <p className="text-sm text-muted-foreground">
                  {i.title} · Due {i.due_date} · {i.environment === "sandbox" ? "Test" : "Live"}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs text-muted-foreground">
                  {i.status === "draft" || i.status === "void" ? "Total" : "Balance due"}
                </p>
                <p className="font-bold text-foreground">
                  {money(
                    i.status === "draft" || i.status === "void"
                      ? i.total_cents
                      : i.total_cents - i.paid_cents,
                  )}
                </p>
                <p
                  className={`text-xs capitalize ${invoiceState(i) === "overdue" ? "text-destructive" : "text-muted-foreground"}`}
                >
                  {invoiceState(i)}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setSelected(i.id)}>
                Open
              </Button>
            </div>
          ))}
        </div>
      )}
      {create && (
        <InvoiceComposer
          leads={leads}
          onClose={() => setCreate(false)}
          onSaved={(id) => {
            setCreate(false);
            setSelected(id);
          }}
        />
      )}
      {invoice && <InvoiceDetail invoice={invoice} onClose={() => setSelected(null)} />}
    </div>
  );
}

function InvoiceComposer({
  leads,
  onClose,
  onSaved,
}: {
  leads: Lead[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const save = useServerFn(createInvoice);
  const qc = useQueryClient();
  const proposals = useQuery(proposalsQuery);
  const [customer, setCustomer] = useState("");
  const [proposal, setProposal] = useState("");
  const [title, setTitle] = useState("Roofing invoice");
  const [items, setItems] = useState<InvoiceItem[]>([
    { description: "Roofing work", quantity: 1, unit_cents: 0 },
  ]);
  const [tax, setTax] = useState(0);
  const [deposit, setDeposit] = useState(0);
  const [language, setLanguage] = useState<DocumentLanguage>("en");
  const [due, setDue] = useState(new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  // invoiceTotals validates every line (description, quantity, price),
  // so mid-edit states — a just-added blank line, a cleared description,
  // a zeroed quantity — throw. The composer must never crash on typing:
  // totals are shown only while the lines are valid, and Save stays
  // disabled until they are.
  let totals: ReturnType<typeof invoiceTotals> | null = null;
  try {
    totals = invoiceTotals(items, tax);
  } catch {
    totals = null;
  }
  function chooseProposal(id: string) {
    setProposal(id === "none" ? "" : id);
    const p = proposals.data?.find((p) => p.id === id);
    if (p) {
      setTitle(p.title);
      setItems([{ description: p.title, quantity: 1, unit_cents: dollarsToCents(p.amount ?? 0) }]);
      // An invoice born from a Spanish proposal starts in Spanish; the
      // roofer can still flip it below before saving.
      setLanguage(parseDocumentLanguage(p.language));
    }
  }
  async function submit() {
    setBusy(true);
    try {
      const result = await save({
        data: {
          lead_id: customer,
          proposal_id: proposal || null,
          title,
          items,
          tax_percent: tax,
          deposit_percent: deposit,
          due_date: due,
          notes,
          environment: getStripeEnvironment(),
          language,
        },
      });
      await qc.invalidateQueries({ queryKey: ["crm-invoices"] });
      toast.success("Invoice saved as draft");
      onSaved(result.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save invoice");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>New invoice</DialogTitle>
          <DialogDescription>Items, tax, deposit and due date for this invoice.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <CustomerSelect
              leads={leads}
              value={customer}
              onChange={(v) => {
                setCustomer(v);
                setProposal("");
              }}
            />
            <Choice
              label="From proposal"
              value={proposal || "none"}
              onChange={chooseProposal}
              options={[
                { value: "none", label: "Custom invoice" },
                ...(proposals.data ?? [])
                  .filter((p) => !p.is_template && p.lead_id === customer)
                  .map((p) => ({ value: p.id, label: p.title })),
              ]}
            />
          </div>
          <Field label="Invoice title">
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <div className="grid gap-2">
            <Choice
              label="Document language"
              value={language}
              onChange={(v) => setLanguage(parseDocumentLanguage(v))}
              options={[
                { value: "en", label: "English" },
                { value: "es", label: "Español" },
              ]}
            />
            <p className="text-xs text-muted-foreground">
              Spanish prints the invoice&apos;s headings, labels and totals in Spanish. Item
              descriptions and notes stay exactly as you type them — your own wording is never
              translated.
            </p>
          </div>
          <div className="space-y-3">
            {items.map((item, index) => (
              <div
                key={index}
                className="grid grid-cols-[1fr_auto] gap-2 border-b border-border pb-3"
              >
                <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
                  <Field label="Description">
                    <Input
                      required
                      aria-label={`Item ${index + 1} description`}
                      value={item.description}
                      onChange={(e) =>
                        setItems(
                          items.map((it, i) =>
                            i === index ? { ...it, description: e.target.value } : it,
                          ),
                        )
                      }
                    />
                  </Field>
                  <NumberField
                    label={`Item ${index + 1} quantity`}
                    value={item.quantity}
                    onChange={(v) =>
                      setItems(items.map((it, i) => (i === index ? { ...it, quantity: v } : it)))
                    }
                  />
                  <NumberField
                    label={`Item ${index + 1} price ($)`}
                    value={item.unit_cents / 100}
                    onChange={(v) =>
                      setItems(
                        items.map((it, i) =>
                          i === index ? { ...it, unit_cents: dollarsToCents(v) } : it,
                        ),
                      )
                    }
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="self-end"
                  aria-label="Remove item"
                  title="Remove item"
                  disabled={items.length === 1}
                  onClick={() => setItems(items.filter((_, i) => i !== index))}
                >
                  <X />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setItems([...items, { description: "", quantity: 1, unit_cents: 0 }])}
            >
              <Plus /> Add item
            </Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <NumberField label="Tax (%)" value={tax} max={100} onChange={setTax} />
            <NumberField label="Deposit (%)" value={deposit} max={100} onChange={setDeposit} />
            <Field label="Due date">
              <Input
                required
                aria-label="Due date"
                type="date"
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
            </Field>
          </div>
          <Field label="Notes / payment terms">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="flex flex-wrap justify-between gap-3 border-t border-border pt-4">
            <div>
              {totals ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Subtotal {money(totals.subtotal)} · Tax {money(totals.tax)}
                  </p>
                  <p className="text-xl font-bold text-foreground">Total {money(totals.total)}</p>
                  <p className="text-sm text-muted-foreground">
                    Deposit {money(Math.round((totals.total * deposit) / 100))}
                  </p>
                </>
              ) : (
                <p className="max-w-xs text-sm text-muted-foreground">
                  Every item needs a description, a quantity above 0 and a price before the totals
                  can be calculated.
                </p>
              )}
            </div>
            <Button type="submit" disabled={busy || !customer || !totals}>
              <Receipt /> {busy ? "Saving…" : "Save draft"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function InvoiceDetail({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const qc = useQueryClient();
  const change = useServerFn(changeInvoiceStatus);
  const cancel = useServerFn(cancelInvoiceCheckout);
  const sendByEmail = useServerFn(sendInvoiceByEmail);
  const payments = useQuery(paymentsQuery);
  const installments = useQuery(installmentsQuery);
  const refunds = useQuery(refundsQuery);
  const refundFn = useServerFn(refundInvoicePayment);
  const invoiceRefunds = (refunds.data ?? []).filter((row) => row.invoice_id === invoice.id);
  const [refundFor, setRefundFor] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState(0);
  const [refundReason, setRefundReason] = useState("");
  const recordTap = useServerFn(recordTapToPayPayment);
  const [tapIntentId, setTapIntentId] = useState("");
  const schedule = (installments.data ?? [])
    .filter((row) => row.invoice_id === invoice.id)
    .map((row) => ({
      position: row.position,
      name: row.name,
      percent: Number(row.percent),
      amount_cents: row.amount_cents,
      paid_cents: row.paid_cents,
      due_date: row.due_date,
    }));
  const [busy, setBusy] = useState(false);
  const [record, setRecord] = useState(false);
  const [amount, setAmount] = useState((invoice.total_cents - invoice.paid_cents) / 100);
  const [method, setMethod] = useState("check");
  const [reference, setReference] = useState("");
  const [received, setReceived] = useState(new Date().toISOString().slice(0, 10));
  const rows = z.array(itemSchema).safeParse(invoice.items);
  const lang = parseDocumentLanguage(invoice.language);
  // The invoice's own company's identity (white-label sweep): the
  // PDF header, the email draft and the WhatsApp opener carry THIS
  // company's name and phone, from its own records.
  const company = useQuery(companyIdentityQuery(invoice.company_id));
  const companyName = company.data?.name ?? "";
  const companyPhone = company.data?.phone ?? null;
  const url = `${window.location.origin}/invoice/${invoice.token}`;
  async function action(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    try {
      await fn();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["crm-invoices"] }),
        qc.invalidateQueries({ queryKey: ["invoice-payments"] }),
      ]);
      toast.success(message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }
  async function recordPayment() {
    const balanceCents = invoice.total_cents - invoice.paid_cents;
    const amountCents = dollarsToCents(amount);
    if (!(amountCents > 0) || amountCents > balanceCents)
      throw new Error(`Enter an amount up to the balance due of ${money(balanceCents)}`);
    const { error } = await supabase.rpc("record_invoice_payment", {
      p_invoice_id: invoice.id,
      p_amount_cents: amountCents,
      p_method: method,
      p_reference: reference,
      p_received_at: new Date(`${received}T12:00:00`).toISOString(),
    });
    if (error) throw new Error(error.message);
    setRecord(false);
  }
  async function submitRefund(paymentId: string) {
    const result = await refundFn({
      data: {
        payment_id: paymentId,
        amount_cents: dollarsToCents(refundAmount),
        reason: refundReason || undefined,
      },
    });
    setRefundFor(null);
    setRefundReason("");
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["invoice-refunds"] }),
      qc.invalidateQueries({ queryKey: ["invoice-installments"] }),
    ]);
    if (result.status === "failed") throw new Error("Stripe reported the refund as failed.");
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Invoice RM-{invoice.number}</DialogTitle>
          <DialogDescription>
            {invoice.customer_name} · {invoice.title}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold capitalize text-primary">
            {invoiceState(invoice)} · {invoice.environment === "sandbox" ? "Test" : "Live"}
            {lang === "es" && <span className="normal-case"> · Español</span>}
          </span>
          <span className="text-sm text-muted-foreground">Due {invoice.due_date}</span>
        </div>
        <div className="divide-y divide-border">
          {rows.success &&
            rows.data.map((i, n) => (
              <div key={n} className="flex gap-4 py-3 text-sm">
                <span className="min-w-0 flex-1 break-words">
                  {i.description} <span className="text-muted-foreground">× {i.quantity}</span>
                </span>
                <span>{money(Math.round(i.quantity * i.unit_cents))}</span>
              </div>
            ))}
        </div>
        <div className="grid grid-cols-2 gap-3 border-y border-border py-4">
          <span>Total</span>
          <span className="text-right font-bold">{money(invoice.total_cents)}</span>
          <span>Deposit requested</span>
          <span className="text-right">{money(invoice.deposit_cents)}</span>
          <span>Payments recorded</span>
          <span className="text-right">{money(invoice.paid_cents)}</span>
          <span className="font-bold">Balance due</span>
          <span className="text-right text-xl font-bold text-primary">
            {money(invoice.total_cents - invoice.paid_cents)}
          </span>
        </div>
        {invoice.status !== "void" && (
          <DrawSchedule
            invoice={invoice}
            schedule={schedule}
            onSaved={() =>
              Promise.all([
                qc.invalidateQueries({ queryKey: ["invoice-installments"] }),
                qc.invalidateQueries({ queryKey: ["crm-invoices"] }),
              ])
            }
          />
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void action(async () => {
                const { generateInvoicePdf } = await import("@/lib/invoice-pdf");
                downloadPdf(
                  await generateInvoicePdf(
                    { ...invoice, installments: schedule },
                    invoice.customer_address,
                    lang,
                    { name: companyName, phone: companyPhone },
                  ),
                  `Invoice RM-${invoice.number}`,
                );
              }, "Invoice downloaded")
            }
          >
            <Download /> PDF
          </Button>
          {invoice.status === "draft" && (
            <Button
              disabled={busy}
              onClick={() =>
                void action(
                  () => change({ data: { id: invoice.id, status: "issued" } }),
                  "Invoice issued — customer link is ready",
                )
              }
            >
              <Link2 /> Issue invoice
            </Button>
          )}
          {invoice.status === "issued" && (
            <>
              <Button
                variant="outline"
                onClick={() =>
                  void action(() => navigator.clipboard.writeText(url), "Invoice link copied")
                }
              >
                <Copy /> Copy link
              </Button>
              <Button variant="outline" asChild>
                <a href={url} target="_blank" rel="noreferrer">
                  View invoice
                </a>
              </Button>
              {invoice.customer_email && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void (async () => {
                      setBusy(true);
                      try {
                        const result = await sendByEmail({ data: { invoice_id: invoice.id } });
                        if (!result.sent) {
                          // Email isn't switched on yet: say so plainly
                          // and leave Email draft as the way to send —
                          // never claim a delivery that didn't happen.
                          toast.info(
                            "Email isn't switched on for the CRM yet — use Email draft to send this invoice.",
                          );
                        } else {
                          toast.success(`Invoice sent to ${result.to}`);
                        }
                      } catch (e) {
                        toast.error(e instanceof Error ? e.message : "Could not send invoice");
                      } finally {
                        setBusy(false);
                      }
                    })()
                  }
                >
                  <Mail /> Send invoice
                </Button>
              )}
              <Button variant="outline" asChild>
                <a
                  href={`mailto:${invoice.customer_email}?subject=${encodeURIComponent(`${docText(lang, "invoiceSubjectWord")} RM-${invoice.number}${companyName ? ` | ${companyName}` : ""}`)}&body=${encodeURIComponent(`${docText(lang, "emailGreeting")} ${invoice.customer_name},\n\n${docText(lang, "invoiceReadyLine")}\n${url}${companyName ? `\n\n${companyPhone ? `${companyName} · ${companyPhone}` : companyName}` : ""}`)}`}
                >
                  <Mail /> Email draft
                </a>
              </Button>
              <Button variant="outline" asChild>
                <a
                  target="_blank"
                  rel="noreferrer"
                  href={`https://wa.me/?text=${encodeURIComponent(`${whatsappInvoiceLine(lang, companyName)} ${url}`)}`}
                >
                  WhatsApp
                </a>
              </Button>
              {invoice.paid_cents < invoice.total_cents && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    // Always open the form on the balance as it stands
                    // now — after a partial payment the amount left over
                    // from the last opening would overstate what's due.
                    if (!record) setAmount((invoice.total_cents - invoice.paid_cents) / 100);
                    setRecord(!record);
                  }}
                >
                  <CreditCard /> Record payment
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    const result = await cancel({ data: { invoice_id: invoice.id } });
                    if ("error" in result) throw new Error(result.error);
                  }, "Pending checkout cleared")
                }
              >
                <X /> Cancel pending checkout
              </Button>
            </>
          )}
          {invoice.status !== "void" && invoice.paid_cents === 0 && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (confirm("Void this invoice? Its customer link will stop working."))
                  void action(
                    () => change({ data: { id: invoice.id, status: "void" } }),
                    "Invoice voided",
                  );
              }}
            >
              <Ban /> Void
            </Button>
          )}
        </div>
        {record && (
          <form
            className="grid gap-4 border-t border-border pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              void action(recordPayment, "Payment recorded");
            }}
          >
            <NumberField
              label="Payment amount ($)"
              value={amount}
              max={(invoice.total_cents - invoice.paid_cents) / 100}
              onChange={setAmount}
            />
            <Choice
              label="Payment method"
              value={method}
              onChange={setMethod}
              options={[
                { value: "check", label: "Check" },
                { value: "cash", label: "Cash" },
                { value: "bank_transfer", label: "Bank transfer / Zelle" },
                { value: "card_external", label: "Card collected elsewhere" },
              ]}
            />
            <Field label="Reference">
              <Input value={reference} onChange={(e) => setReference(e.target.value)} />
            </Field>
            <Field label="Received date">
              <Input
                aria-label="Received date"
                required
                type="date"
                value={received}
                onChange={(e) => setReceived(e.target.value)}
              />
            </Field>
            <Button type="submit" disabled={busy}>
              Save payment
            </Button>
          </form>
        )}
        {invoice.status === "issued" && invoice.paid_cents < invoice.total_cents && (
          <div className="space-y-2 rounded-md border border-border p-3">
            <h3 className="font-semibold text-foreground">Collect in person (tap to pay)</h3>
            <p className="text-sm text-muted-foreground">
              The tap itself runs in the companion phone app through Stripe Terminal — Apple and
              Google require a native app for it, so it can't happen on this web page. Once a tap
              payment has been collected, paste its Stripe payment ID here and the CRM verifies it
              with Stripe and matches it to this invoice.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Stripe payment ID (pi_…)">
                <Input
                  value={tapIntentId}
                  onChange={(e) => setTapIntentId(e.target.value)}
                  placeholder="pi_…"
                />
              </Field>
              <Button
                type="button"
                variant="outline"
                disabled={busy || !tapIntentId.trim()}
                onClick={() =>
                  void action(async () => {
                    await recordTap({
                      data: { invoice_id: invoice.id, payment_intent_id: tapIntentId.trim() },
                    });
                    setTapIntentId("");
                    await qc.invalidateQueries({ queryKey: ["invoice-installments"] });
                  }, "Tap payment matched to this invoice")
                }
              >
                Match tap payment
              </Button>
            </div>
          </div>
        )}
        <h3 className="font-semibold text-foreground">Payment history</h3>
        {(payments.data ?? [])
          .filter((p) => p.invoice_id === invoice.id)
          .map((p) => {
            const paymentRefunds = invoiceRefunds.filter((row) => row.payment_id === p.id);
            const refundable = refundableRemainingCents(p.amount_cents, paymentRefunds);
            return (
              <div key={p.id} className="border-b border-border pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    {p.method.replaceAll("_", " ")} · {new Date(p.received_at).toLocaleDateString()}
                    <br />
                    <span className="break-all text-xs text-muted-foreground">{p.reference}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="font-bold">{money(p.amount_cents)}</span>
                    {p.method === "stripe" && refundable > 0 && invoice.status !== "void" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setRefundFor(refundFor === p.id ? null : p.id);
                          setRefundAmount(refundable / 100);
                          setRefundReason("");
                        }}
                      >
                        Refund
                      </Button>
                    )}
                  </span>
                </div>
                {paymentRefunds.map((row) => (
                  <p key={row.id} className="mt-1 text-xs text-muted-foreground">
                    Refund · {new Date(row.created_at).toLocaleDateString()} · {row.status}
                    {row.reason ? ` · ${row.reason}` : ""} · −{money(row.amount_cents)}
                  </p>
                ))}
                {refundFor === p.id && (
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <Field label="Refund amount ($)">
                      <Input
                        type="number"
                        min={0.01}
                        step="0.01"
                        max={refundable / 100}
                        value={refundAmount || ""}
                        onChange={(e) => setRefundAmount(Number(e.target.value))}
                      />
                    </Field>
                    <Field label="Reason (optional)">
                      <Input
                        value={refundReason}
                        onChange={(e) => setRefundReason(e.target.value)}
                        placeholder="Customer request"
                      />
                    </Field>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void action(
                          () => submitRefund(p.id),
                          "Refund submitted — the balance updates when the provider confirms it",
                        )
                      }
                    >
                      Send refund
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        {!payments.data?.some((p) => p.invoice_id === invoice.id) && (
          <p className="text-sm text-muted-foreground">No payments recorded.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Draw schedule editor (payment build phase 2, migration 0103).
 * The schedule replaces the deposit + balance split: the customer
 * link collects the currently-due draw, and recorded payments fill
 * the draws oldest-first. It can only be set or changed before the
 * invoice takes any money — after that it is shown read-only with
 * each draw's derived status, so the promise the customer saw can
 * never be rewritten underneath a payment.
 */
function DrawSchedule({
  invoice,
  schedule,
  onSaved,
}: {
  invoice: Invoice;
  schedule: {
    position: number;
    name: string;
    percent: number;
    amount_cents: number;
    paid_cents: number;
    due_date: string | null;
  }[];
  onSaved: () => Promise<unknown>;
}) {
  const save = useServerFn(setInvoiceInstallments);
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<InstallmentInput[]>([]);
  const [busy, setBusy] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const canEdit = invoice.paid_cents === 0 && invoice.status !== "void";
  const percentSum = rows.reduce((sum, row) => sum + (Number(row.percent) || 0), 0);
  const previewAmounts = computeInstallmentAmounts(
    invoice.total_cents,
    rows.map((row) => Number(row.percent) || 0),
  );

  function openEditor() {
    setRows(
      schedule.length
        ? schedule.map((row) => ({
            name: row.name,
            percent: row.percent,
            due_date: row.due_date,
          }))
        : DEFAULT_DRAW_SCHEDULE.map((row) => ({ ...row })),
    );
    setEditing(true);
  }

  async function onSaveSchedule() {
    setBusy(true);
    try {
      await save({ data: { invoice_id: invoice.id, installments: rows } });
      await onSaved();
      setEditing(false);
      toast.success("Draw schedule saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the draw schedule");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border-b border-border py-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-foreground">Draw schedule</h3>
        {canEdit && !editing && (
          <Button variant="outline" size="sm" onClick={openEditor}>
            {schedule.length ? "Edit schedule" : "Add draw schedule"}
          </Button>
        )}
      </div>
      {!editing && schedule.length === 0 && (
        <p className="mt-1 text-sm text-muted-foreground">
          No schedule — this invoice collects a deposit, then the balance.
        </p>
      )}
      {!editing &&
        schedule.map((row) => (
          <div
            key={row.position}
            className="flex flex-wrap justify-between gap-2 border-b border-border py-2 text-sm last:border-0"
          >
            <span>
              {row.name}
              {row.due_date && <span className="text-muted-foreground"> · due {row.due_date}</span>}
              <span className="ml-2 capitalize text-primary">{installmentStatus(row, today)}</span>
            </span>
            <span>
              {money(row.paid_cents)} / {money(row.amount_cents)}
            </span>
          </div>
        ))}
      {editing && (
        <form
          className="mt-3 grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void onSaveSchedule();
          }}
        >
          {rows.map((row, index) => (
            <div key={index} className="grid grid-cols-[1fr_90px_150px_auto] items-end gap-2">
              <Field label={index === 0 ? "Draw name" : ""}>
                <Input
                  aria-label="Draw name"
                  required
                  maxLength={120}
                  value={row.name}
                  onChange={(e) =>
                    setRows(rows.map((r, i) => (i === index ? { ...r, name: e.target.value } : r)))
                  }
                />
              </Field>
              <Field label={index === 0 ? "% of total" : ""}>
                <Input
                  aria-label="Percent of total"
                  type="number"
                  min={0.1}
                  max={100}
                  step="0.1"
                  required
                  value={row.percent}
                  onChange={(e) =>
                    setRows(
                      rows.map((r, i) =>
                        i === index ? { ...r, percent: Number(e.target.value) } : r,
                      ),
                    )
                  }
                />
              </Field>
              <Field label={index === 0 ? "Due date" : ""}>
                <Input
                  aria-label="Due date"
                  type="date"
                  value={row.due_date ?? ""}
                  onChange={(e) =>
                    setRows(
                      rows.map((r, i) =>
                        i === index ? { ...r, due_date: e.target.value || null } : r,
                      ),
                    )
                  }
                />
              </Field>
              <Button
                type="button"
                variant="ghost"
                disabled={rows.length <= 1}
                onClick={() => setRows(rows.filter((_, i) => i !== index))}
              >
                <X />
              </Button>
              <p className="col-span-4 text-xs text-muted-foreground">
                Collects {money(previewAmounts[index] ?? 0)}
              </p>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={rows.length >= 12}
              onClick={() => setRows([...rows, { name: "", percent: 0, due_date: null }])}
            >
              <Plus /> Add draw
            </Button>
            <span
              className={`text-sm ${Math.abs(percentSum - 100) <= 0.01 ? "text-muted-foreground" : "font-semibold text-destructive"}`}
            >
              Percents add up to {percentSum.toFixed(1)}% — they must total 100%.
            </span>
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || Math.abs(percentSum - 100) > 0.01}>
              {busy ? "Saving…" : "Save schedule"}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
