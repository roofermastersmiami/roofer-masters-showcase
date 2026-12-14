import { createFileRoute, Link } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { z } from "zod";
import {
  BadgeCheck,
  CalendarDays,
  Camera,
  Check,
  CreditCard,
  FileText,
  HardHat,
  Phone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CompanyBrand } from "@/components/site/CompanyBrand";
import { brandedPageTitle } from "@/lib/company-branding";
import { PaymentTestModeBanner } from "@/components/PaymentTestModeBanner";
import { getHomeownerPortal } from "@/lib/homeowner-portal.functions";
import {
  CUSTOMER_STAGE_ORDER,
  CUSTOMER_STAGE_TEXT,
  customerStageForJob,
  customerStageIndex,
} from "@/lib/homeowner-portal";
import { JOB_PHOTO_STAGE_LABELS, type JobPhotoStage } from "@/lib/job-photos";
import { docText, formatDocumentDate, type DocumentLanguage } from "@/lib/document-language";
import { money } from "@/lib/crm-schema";
import { getStripeEnvironment } from "@/lib/stripe";
import { pageMeta } from "@/lib/seo";

function environment() {
  try {
    return getStripeEnvironment();
  } catch {
    return null;
  }
}
const portalQuery = (token: string) =>
  queryOptions({
    queryKey: ["homeowner-portal", token, environment()],
    queryFn: () => getHomeownerPortal({ data: { token, environment: environment() } }),
    staleTime: 0,
    refetchInterval: 45000,
  });
const checklistSchema = z.array(z.object({ title: z.string(), done: z.boolean() }));
const date = (value: string, language: DocumentLanguage) =>
  formatDocumentDate(value.length === 10 ? value : value.slice(0, 10), language);

export const Route = createFileRoute("/job-portal/$token")({
  head: ({ loaderData }) => ({
    meta: [
      ...pageMeta(
        brandedPageTitle("Your Roof Project", loaderData?.company),
        "Your private roofing project page: progress, schedule, photos, documents and invoice payments.",
      ),
      { name: "robots", content: "noindex,nofollow,noarchive" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  loader: ({ params, context }) => context.queryClient.ensureQueryData(portalQuery(params.token)),
  component: HomeownerPortal,
});

function HomeownerPortal() {
  const { token } = Route.useParams();
  const { data: portal } = useSuspenseQuery(portalQuery(token));
  if (!portal)
    return (
      <main className="mx-auto max-w-xl px-5 py-20 text-center">
        <h1 className="text-3xl font-bold">{docText("en", "portalUnavailableTitle")}</h1>
        <p className="mt-4 text-muted-foreground">{docText("en", "portalUnavailableBody")}</p>
        <Button asChild className="mt-6">
          <a href="tel:3059423093">
            <Phone /> 305-942-3093
          </a>
        </Button>
      </main>
    );
  const language = portal.language as DocumentLanguage;
  const t = (key: Parameters<typeof docText>[1]) => docText(language, key);
  const job = portal.job;
  const stage = customerStageForJob(job);
  const stageIndex = customerStageIndex(job);
  const parsed = checklistSchema.safeParse(job.checklist);
  const checklist = parsed.success ? parsed.data : [];
  const balance = portal.invoices.reduce(
    (sum, i) => sum + Math.max(0, i.total_cents - i.paid_cents),
    0,
  );
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-8">
          <CompanyBrand branding={portal.company} className="h-20" />
          <Button asChild variant="outline">
            <a href="tel:3059423093">
              <Phone /> 305-942-3093
            </a>
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-8 sm:px-8 sm:py-12">
        <p className="text-xs font-bold uppercase tracking-wider text-primary">
          {t("portalTitle")}
        </p>
        <h1 className="mt-2 break-words font-display text-3xl font-bold sm:text-4xl">
          {t("portalWelcome")}
          {portal.name ? `, ${portal.name}` : ""}
        </h1>
        <h2 className="mt-2 break-words text-xl font-semibold">{job.title}</h2>

        <section className="py-8">
          <h3 className="flex items-center gap-2 text-xl font-bold">
            <HardHat className="size-5 text-primary" /> {t("portalProgress")}
          </h3>
          <p className="mt-3 text-2xl font-bold text-primary">{t(CUSTOMER_STAGE_TEXT[stage])}</p>
          <ol className="mt-5 grid gap-2 sm:grid-cols-5">
            {CUSTOMER_STAGE_ORDER.map((key, index) => (
              <li
                key={key}
                className={`rounded-lg border p-3 text-sm ${
                  index <= stageIndex
                    ? "border-primary bg-card font-semibold"
                    : "border-border text-muted-foreground"
                }`}
              >
                {t(CUSTOMER_STAGE_TEXT[key])}
              </li>
            ))}
          </ol>
          <dl className="mt-6 grid grid-cols-2 gap-3 text-sm sm:max-w-md">
            <dt className="text-muted-foreground">{t("portalStartDate")}</dt>
            <dd>{job.start_date ? date(job.start_date, language) : t("portalNotScheduled")}</dd>
            <dt className="text-muted-foreground">{t("portalInspection")}</dt>
            <dd>
              {job.inspection_at ? date(job.inspection_at, language) : t("portalNotScheduled")}
            </dd>
          </dl>
          {checklist.length > 0 && (
            <div className="mt-6 border-t border-border pt-4">
              <p className="text-xs font-semibold text-muted-foreground">
                {checklist.filter((c) => c.done).length} of {checklist.length}{" "}
                {t("portalMilestones").toLowerCase()}
              </p>
              <ul className="mt-3 grid gap-2">
                {checklist.map((c, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <Check
                      className={`mt-0.5 size-4 shrink-0 ${c.done ? "text-primary" : "text-muted-foreground/30"}`}
                    />
                    <span className={c.done ? "text-foreground" : "text-muted-foreground"}>
                      {c.title}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="border-t border-border py-8">
          <h3 className="flex items-center gap-2 text-xl font-bold">
            <Camera className="size-5 text-primary" /> {t("portalPhotos")}
          </h3>
          {!portal.photos.length && (
            <p className="py-6 text-sm text-muted-foreground">{t("portalNoPhotos")}</p>
          )}
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {portal.photos.map((photo, i) => (
              <figure key={i} className="min-w-0">
                <img
                  src={photo.url}
                  alt={JOB_PHOTO_STAGE_LABELS[photo.stage as JobPhotoStage]}
                  className="aspect-[4/3] w-full rounded-lg border border-border object-cover"
                  loading="lazy"
                />
                <figcaption className="mt-1 text-xs text-muted-foreground">
                  {JOB_PHOTO_STAGE_LABELS[photo.stage as JobPhotoStage]}
                  {photo.captured_at ? ` · ${date(photo.captured_at, language)}` : ""}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        <section className="border-t border-border py-8">
          <h3 className="flex items-center gap-2 text-xl font-bold">
            <FileText className="size-5 text-primary" /> {t("portalDocuments")}
          </h3>
          {!portal.document && (
            <p className="py-6 text-sm text-muted-foreground">{t("portalNoDocuments")}</p>
          )}
          {portal.document && (
            <article className="mt-5 max-w-xl rounded-lg border border-border bg-card p-5">
              <h4 className="break-words text-lg font-bold">{portal.document.title}</h4>
              <p className="mt-2 text-sm text-muted-foreground">
                {portal.document.category}
                {portal.document.amount !== null
                  ? ` · ${money(Math.round(portal.document.amount * 100))}`
                  : ""}
              </p>
              {portal.document.signedName && (
                <p className="mt-4 flex items-center gap-2 font-semibold text-primary">
                  <BadgeCheck className="size-5" /> {t("portalSignedProposal")} ·{" "}
                  {portal.document.signedName}
                </p>
              )}
              {portal.document.url && (
                <Button asChild className="mt-5" variant="outline">
                  <a href={portal.document.url} target="_blank" rel="noreferrer">
                    <FileText /> {t("portalViewDocument")}
                  </a>
                </Button>
              )}
            </article>
          )}
        </section>

        <section className="border-t border-border py-8">
          <h3 className="mb-4 flex items-center gap-2 text-xl font-bold">
            <CreditCard className="size-5 text-primary" /> {t("invoiceWord")} · {money(balance)}{" "}
            {t("balanceDue")}
          </h3>
          <PaymentTestModeBanner />
          {!portal.invoices.length && (
            <p className="py-6 text-sm text-muted-foreground">{t("portalNoInvoices")}</p>
          )}
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            {portal.invoices.map((i) => {
              const remaining = Math.max(0, i.total_cents - i.paid_cents);
              return (
                <article key={i.id} className="min-w-0 rounded-lg border border-border bg-card p-5">
                  <p className="text-xs font-bold text-primary">RM-{i.number}</p>
                  <h4 className="mt-2 break-words text-lg font-bold">{i.title}</h4>
                  <p className="mt-4 text-sm text-muted-foreground">
                    {t("invoiceTotal")} {money(i.total_cents)} · {t("paymentsRecorded")}{" "}
                    {money(i.paid_cents)}
                  </p>
                  <p className="mt-3 text-2xl font-bold">
                    {money(remaining)}{" "}
                    <span className="text-sm font-normal text-muted-foreground">
                      {t("balanceDue")}
                    </span>
                  </p>
                  <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                    <CalendarDays className="size-4" /> {t("due")} {date(i.due_date, language)}
                  </p>
                  {/* Balances pay through the existing invoice payment link — no second payment path. */}
                  <Button asChild className="mt-5">
                    <Link
                      to="/invoice/$token"
                      params={{ token: i.token }}
                      search={{ session_id: "" }}
                    >
                      <CreditCard />{" "}
                      {remaining > 0 ? t("portalViewPayInvoice") : t("portalViewInvoice")}
                    </Link>
                  </Button>
                </article>
              );
            })}
          </div>
        </section>
        <footer className="mt-6 border-t border-border py-6 text-sm text-muted-foreground">
          <a href="mailto:roofermasters@gmail.com" className="break-all text-primary">
            roofermasters@gmail.com
          </a>
          <p className="mt-2">Miami-Dade & Broward · Hablamos español</p>
        </footer>
      </main>
    </div>
  );
}
