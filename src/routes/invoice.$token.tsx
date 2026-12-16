import { createFileRoute, ClientOnly } from "@tanstack/react-router";
import { queryOptions, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from "@stripe/react-stripe-js";
import { z } from "zod";
import { Download, CreditCard, BadgeCheck, Landmark } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CompanyBrand } from "@/components/site/CompanyBrand";
import { brandedPageTitle } from "@/lib/company-branding";
import { PaymentTestModeBanner } from "@/components/PaymentTestModeBanner";
import { getSharedInvoice } from "@/lib/invoices.functions";
import {
  docText,
  formatDocumentDate,
  onlinePaymentUnavailable,
  parseDocumentLanguage,
  paymentSetupIncomplete,
} from "@/lib/document-language";
import { createInvoiceCheckout, confirmInvoiceCheckout } from "@/lib/invoice-payments.functions";
import { createInvoiceAchCheckout } from "@/lib/payments/payment-settings.functions";
import {
  currentInstallment,
  installmentRemaining,
  installmentStatus,
  parseInstallments,
} from "@/lib/invoice-installments";
import { getStripe, getStripeEnvironment } from "@/lib/stripe";
import { money, itemSchema, paymentAmount } from "@/lib/crm-schema";
import { pageMeta } from "@/lib/seo";
import { downloadPdf } from "@/components/dashboard/proposal-data";

const invoiceQuery = (token: string) =>
  queryOptions({
    queryKey: ["shared-invoice", token],
    queryFn: () => getSharedInvoice({ data: { token } }),
  });
export const Route = createFileRoute("/invoice/$token")({
  validateSearch: (search: Record<string, unknown>) => ({
    session_id:
      typeof search["session_id"] === "string" && /^cs_[a-zA-Z0-9_]+$/.test(search["session_id"])
        ? search["session_id"]
        : "",
  }),
  head: ({ loaderData }) => ({
    meta: [
      ...pageMeta(
        brandedPageTitle("Your Roofing Invoice", loaderData?.company),
        "View your private roofing invoice and pay a deposit or balance securely.",
      ),
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  loader: ({ params, context }) => context.queryClient.ensureQueryData(invoiceQuery(params.token)),
  component: SharedInvoice,
});
function SharedInvoice() {
  const { token } = Route.useParams();
  const { session_id } = Route.useSearch();
  const { data: invoice } = useSuspenseQuery(invoiceQuery(token));
  const qc = useQueryClient();
  const confirm = useServerFn(confirmInvoiceCheckout);
  const achCheckout = useServerFn(createInvoiceAchCheckout);
  const [kind, setKind] = useState<"deposit" | "balance" | "installment" | null>(null);
  const [checking, setChecking] = useState(false);
  const [paymentMessage, setPaymentMessage] = useState("");
  const [achBusy, setAchBusy] = useState(false);
  const [achMessage, setAchMessage] = useState("");
  // The invoice's own language (migration 0098) drives every generated
  // string on this page; roofer-typed title/items/notes print as written.
  const lang = parseDocumentLanguage(invoice?.language);
  useEffect(() => {
    if (!session_id) return;
    let mounted = true;
    setChecking(true);
    void (async () => {
      try {
        const result = await confirm({
          data: { token, session_id, environment: getStripeEnvironment() },
        });
        if (mounted) {
          setPaymentMessage(
            "error" in result
              ? result.error
              : result.paid
                ? docText(lang, "paymentConfirmed")
                : docText(lang, "paymentProcessing"),
          );
          await qc.invalidateQueries({ queryKey: ["shared-invoice", token] });
        }
      } catch (e) {
        if (mounted)
          setPaymentMessage(e instanceof Error ? e.message : docText(lang, "paymentConfirmFailed"));
      } finally {
        if (mounted) setChecking(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [token, session_id, confirm, qc, lang]);
  // Bank payment (ACH) through the payment layer: the server only
  // offers this when the company has connected its own bank-payment
  // account, and the customer approves the payment on the provider's
  // hosted page — this page never collects bank details.
  async function startAchPayment(achKind: "deposit" | "balance") {
    if (!invoice) return;
    setAchBusy(true);
    setAchMessage("");
    try {
      const result = await achCheckout({
        data: { token, kind: achKind, environment: invoice.environment },
      });
      if ("error" in result) {
        setAchMessage(result.error);
      } else if ("redirectUrl" in result) {
        window.location.assign(result.redirectUrl);
      } else {
        setAchMessage(docText(lang, "checkoutUnavailable"));
      }
    } catch (e) {
      setAchMessage(e instanceof Error ? e.message : docText(lang, "paymentLoadFailed"));
    } finally {
      setAchBusy(false);
    }
  }
  if (!invoice)
    return (
      <main className="mx-auto max-w-lg px-6 py-20 text-center">
        <h1 className="text-2xl font-bold text-foreground">
          {docText(lang, "invoiceUnavailableTitle")}
        </h1>
        <p className="mt-3 text-muted-foreground">{docText(lang, "invoiceUnavailableBody")}</p>
      </main>
    );
  // A malformed items payload must not take the homeowner's payment
  // page down: degrade to no line items (the stored totals below still
  // render) instead of throwing during render.
  const parsedItems = z.array(itemSchema).safeParse(invoice.items);
  const items = parsedItems.success ? parsedItems.data : [];
  const balance = invoice.total_cents - invoice.paid_cents;
  const deposit = paymentAmount(invoice, "deposit");
  // Draw schedule (phase 2): when the invoice carries one, the page
  // collects the currently-due installment instead of deposit /
  // balance — the schedule replaces that split entirely.
  const installments = parseInstallments(invoice.installments);
  const dueInstallment = currentInstallment(installments);
  const todayIso = new Date().toISOString().slice(0, 10);
  const installmentStatusText = (status: ReturnType<typeof installmentStatus>) =>
    status === "paid"
      ? docText(lang, "installmentPaid")
      : status === "partial"
        ? docText(lang, "installmentPartPaid")
        : status === "overdue"
          ? docText(lang, "installmentOverdue")
          : docText(lang, "installmentDue");
  const canPay = import.meta.env["VITE_PAYMENTS_CLIENT_TOKEN"]?.startsWith(
    invoice.environment === "sandbox" ? "pk_test_" : "pk_live_",
  );
  return (
    <>
      <PaymentTestModeBanner />
      <main className="mx-auto max-w-3xl px-5 py-10 sm:py-16">
        <header className="flex flex-wrap justify-between gap-5 border-b border-border pb-8">
          <CompanyBrand branding={invoice.company} className="h-20" />
          <div className="text-right">
            <p className="text-sm font-bold uppercase text-primary">
              {docText(lang, "invoiceSubjectWord")} RM-{invoice.number}
            </p>
            <p className="text-sm text-muted-foreground">
              {docText(lang, "due")} {formatDocumentDate(invoice.due_date, lang)}
            </p>
          </div>
        </header>
        <h1 className="mt-8 text-3xl font-bold text-foreground">{invoice.title}</h1>
        <p className="mt-2 text-muted-foreground">
          {docText(lang, "preparedFor")} {invoice.customer_name}
        </p>
        {checking && <p className="mt-5 text-primary">{docText(lang, "confirmingPayment")}</p>}
        {paymentMessage && (
          <p
            role="status"
            className="mt-5 border-l-2 border-primary bg-accent p-4 text-accent-foreground"
          >
            {paymentMessage}
          </p>
        )}
        <div className="mt-8 divide-y divide-border border-y border-border">
          {items.map((i, n) => (
            <div key={n} className="flex gap-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="break-words font-semibold text-foreground">{i.description}</p>
                <p className="text-sm text-muted-foreground">
                  {i.quantity} × {money(i.unit_cents)}
                </p>
              </div>
              <span className="text-foreground">
                {money(Math.round(i.quantity * i.unit_cents))}
              </span>
            </div>
          ))}
        </div>
        <dl className="ml-auto mt-6 grid max-w-sm grid-cols-2 gap-3 text-sm">
          <dt>{docText(lang, "subtotal")}</dt>
          <dd className="text-right">{money(invoice.subtotal_cents)}</dd>
          <dt>{docText(lang, "includedTax")}</dt>
          <dd className="text-right">{money(invoice.tax_cents)}</dd>
          <dt>{docText(lang, "invoiceTotal")}</dt>
          <dd className="text-right font-bold">{money(invoice.total_cents)}</dd>
          <dt>{docText(lang, "paymentsRecorded")}</dt>
          <dd className="text-right">{money(invoice.paid_cents)}</dd>
          <dt className="font-bold">{docText(lang, "balanceDue")}</dt>
          <dd className="text-right text-xl font-bold text-primary">{money(balance)}</dd>
        </dl>
        {invoice.notes && (
          <p className="mt-8 whitespace-pre-wrap text-sm text-muted-foreground">{invoice.notes}</p>
        )}
        {installments.length > 0 && (
          <section className="mt-8">
            <h2 className="text-lg font-bold">{docText(lang, "drawSchedule")}</h2>
            <div className="mt-3 divide-y divide-border border-y border-border">
              {installments.map((installment) => (
                <div
                  key={installment.position}
                  className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3"
                >
                  <span className="min-w-0 flex-1 break-words font-semibold text-foreground">
                    {installment.name}
                    {installment.due_date && (
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        {docText(lang, "due")} {formatDocumentDate(installment.due_date, lang)}
                      </span>
                    )}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {money(installment.paid_cents)} / {money(installment.amount_cents)}
                  </span>
                  <span className="text-sm font-semibold text-primary">
                    {installmentStatusText(installmentStatus(installment, todayIso))}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
        <div className="mt-8 flex flex-wrap gap-3">
          <Button
            variant="outline"
            onClick={async () => {
              try {
                const { generateInvoicePdf } = await import("@/lib/invoice-pdf");
                downloadPdf(
                  await generateInvoicePdf(invoice, "", lang, {
                    name: invoice.company?.name ?? null,
                    phone: invoice.company?.phone ?? null,
                  }),
                  `Invoice RM-${invoice.number}`,
                );
              } catch {
                toast.error(docText(lang, "downloadFailed"));
              }
            }}
          >
            <Download /> {docText(lang, "downloadInvoice")}
          </Button>
          {balance === 0 ? (
            <p className="flex items-center gap-2 font-semibold text-primary">
              <BadgeCheck /> {docText(lang, "paidInFull")}
            </p>
          ) : installments.length > 0 ? (
            canPay && dueInstallment ? (
              <Button onClick={() => setKind("installment")} disabled={checking}>
                <CreditCard /> {docText(lang, "payInstallment")} {dueInstallment.name}{" "}
                {money(installmentRemaining(dueInstallment))}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">
                {onlinePaymentUnavailable(lang, invoice.company?.phone)}
              </p>
            )
          ) : canPay ? (
            <>
              {deposit >= 50 && (
                <Button onClick={() => setKind("deposit")} disabled={checking}>
                  <CreditCard /> {docText(lang, "payDeposit")} {money(deposit)}
                </Button>
              )}
              <Button onClick={() => setKind("balance")} disabled={checking}>
                <CreditCard /> {docText(lang, "payBalance")} {money(balance)}
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {onlinePaymentUnavailable(lang, invoice.company?.phone)}
            </p>
          )}
        </div>
        {kind && (
          <section className="mt-10 border-t border-border pt-6">
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-xl font-bold">{docText(lang, "securePayment")}</h2>
              <Button variant="ghost" onClick={() => setKind(null)}>
                {docText(lang, "close")}
              </Button>
            </div>
            <ClientOnly>
              <InvoiceCheckout
                key={kind}
                token={token}
                kind={kind}
                lang={lang}
                companyPhone={invoice.company?.phone ?? null}
              />
            </ClientOnly>
          </section>
        )}
        {invoice.ach_available && balance > 0 && installments.length === 0 && (
          <section className="mt-10 border-t border-border pt-6">
            <h2 className="text-xl font-bold">{docText(lang, "payByBank")}</h2>
            <p className="mt-2 text-sm text-muted-foreground">{docText(lang, "bankPaymentNote")}</p>
            {achMessage && (
              <p
                role="status"
                className="mt-4 border-l-2 border-primary bg-accent p-4 text-accent-foreground"
              >
                {achMessage}
              </p>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              {deposit >= 50 && (
                <Button
                  variant="outline"
                  disabled={achBusy}
                  onClick={() => void startAchPayment("deposit")}
                >
                  <Landmark /> {docText(lang, "payDeposit")} {money(deposit)}
                </Button>
              )}
              <Button
                variant="outline"
                disabled={achBusy}
                onClick={() => void startAchPayment("balance")}
              >
                <Landmark /> {docText(lang, "payBalance")} {money(balance)}
              </Button>
            </div>
          </section>
        )}
        <footer className="mt-12 border-t border-border pt-6 text-sm text-muted-foreground">
          {invoice.company?.name}
          {invoice.company?.phone && (
            <>
              {" · "}
              <a
                href={`tel:${invoice.company.phone.replace(/[^+\d]/g, "")}`}
                className="font-semibold text-primary"
              >
                {invoice.company.phone}
              </a>
            </>
          )}
        </footer>
      </main>
    </>
  );
}
function InvoiceCheckout({
  token,
  kind,
  lang,
  companyPhone,
}: {
  token: string;
  kind: "deposit" | "balance" | "installment";
  lang: ReturnType<typeof parseDocumentLanguage>;
  companyPhone: string | null;
}) {
  const create = useServerFn(createInvoiceCheckout);
  const [error, setError] = useState("");
  const fetchClientSecret = async () => {
    try {
      const result = await create({ data: { token, kind, environment: getStripeEnvironment() } });
      if ("error" in result) throw new Error(result.error);
      if (!result.clientSecret) throw new Error(docText(lang, "checkoutUnavailable"));
      return result.clientSecret;
    } catch (e) {
      const message = e instanceof Error ? e.message : docText(lang, "paymentLoadFailed");
      setError(message);
      throw e;
    }
  };
  if (error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error.includes("head office address") ? paymentSetupIncomplete(lang, companyPhone) : error}
      </p>
    );
  return (
    <EmbeddedCheckoutProvider stripe={getStripe()} options={{ fetchClientSecret }}>
      <EmbeddedCheckout />
    </EmbeddedCheckoutProvider>
  );
}
