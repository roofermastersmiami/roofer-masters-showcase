import { createFileRoute } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  FileText,
  Download,
  Phone,
  PenLine,
  Loader2,
  BadgeCheck,
  Check,
  Landmark,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CompanyBrand } from "@/components/site/CompanyBrand";
import { brandedPageDescription, brandedPageTitle } from "@/lib/company-branding";
import { SignaturePad } from "@/components/dashboard/SignaturePad";
import { getSharedProposal, signSharedProposal } from "@/lib/proposals.functions";
import type { ProposalOption, SignatureMethod } from "@/lib/proposal-signing";
import {
  consentLabel,
  docText,
  formatDocumentDateTime,
  parseDocumentLanguage,
  signedFollowUp,
  type DocumentLanguage,
} from "@/lib/document-language";

const sharedQuery = (token: string) =>
  queryOptions({
    queryKey: ["shared-proposal", token],
    queryFn: () => getSharedProposal({ data: { token } }),
    staleTime: 0,
  });
export const Route = createFileRoute("/proposal/$token")({
  head: ({ loaderData }) => ({
    meta: [
      { title: brandedPageTitle("Your Roofing Proposal", loaderData?.company) },
      {
        name: "description",
        content: brandedPageDescription("View your private roofing proposal", loaderData?.company),
      },
      {
        property: "og:title",
        content: brandedPageTitle("Your Roofing Proposal", loaderData?.company),
      },
      {
        property: "og:description",
        content: brandedPageDescription("View your private roofing proposal", loaderData?.company),
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  loader: ({ params, context }) => context.queryClient.ensureQueryData(sharedQuery(params.token)),
  component: SharedProposal,
});

function toDataUrl(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:image/png;base64,${btoa(binary)}`;
}

/** Render a typed name as a script-style signature image (the typed signature IS the name). */
function typedSignatureDataUrl(name: string): string {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 170;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser.");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#13202b";
  ctx.textBaseline = "middle";
  let size = 76;
  const fonts = '"Brush Script MT", "Segoe Script", "Snell Roundhand", "Apple Chancery", cursive';
  ctx.font = `italic ${size}px ${fonts}`;
  while (size > 24 && ctx.measureText(name).width > canvas.width - 32) {
    size -= 4;
    ctx.font = `italic ${size}px ${fonts}`;
  }
  ctx.fillText(name, 16, canvas.height / 2 + 6);
  return canvas.toDataURL("image/png");
}

function money(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function OptionPicker({
  options,
  selectedId,
  onSelect,
  lang,
}: {
  options: ProposalOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  lang: DocumentLanguage;
}) {
  if (options.length === 0) return null;
  return (
    <div className="mt-6 rounded-lg border border-border bg-card p-5">
      <h2 className="text-lg font-bold">{docText(lang, "chooseOption")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{docText(lang, "chooseOptionHelp")}</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {options.map((option) => {
          const selected = option.id === selectedId;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => onSelect(option.id)}
              aria-pressed={selected}
              className={`rounded-lg border p-4 text-left ${
                selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border"
              }`}
            >
              <span className="flex items-center justify-between gap-2 font-bold">
                {option.name}
                {selected && <Check className="size-4 text-primary" />}
              </span>
              {option.description && (
                <span className="mt-1 block text-sm text-muted-foreground">
                  {option.description}
                </span>
              )}
              <span className="mt-2 block text-lg font-bold">{money(option.total_cents)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SignOff({
  token,
  signedName,
  signedAt,
  signedOptionName,
  signedOptionTotalCents,
  signedUrl,
  options,
  lang,
  company,
}: {
  token: string;
  signedName: string | null;
  signedAt: string | null;
  signedOptionName: string | null;
  signedOptionTotalCents: number | null;
  signedUrl: string | null;
  options: ProposalOption[];
  lang: DocumentLanguage;
  company: { name: string; phone: string | null };
}) {
  const sign = useServerFn(signSharedProposal);
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [method, setMethod] = useState<SignatureMethod>("drawn");
  const [signature, setSignature] = useState<Uint8Array | null>(null);
  const [optionId, setOptionId] = useState<string | null>(
    options.length === 1 ? (options[0]?.id ?? null) : null,
  );
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  if (signedName && signedAt) {
    return (
      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <p className="flex items-center gap-2 font-semibold">
          <BadgeCheck className="text-primary" /> {docText(lang, "signedBy")} {signedName}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {docText(lang, "signedOn")} {formatDocumentDateTime(signedAt, lang)}.{" "}
          {signedFollowUp(lang, company.name)}
        </p>
        {signedOptionName && (
          <p className="mt-1 text-sm text-muted-foreground">
            {docText(lang, "signedOptionLine")}: {signedOptionName}
            {signedOptionTotalCents !== null ? ` — ${money(signedOptionTotalCents)}` : ""}
          </p>
        )}
        {signedUrl && (
          <Button asChild className="mt-3" variant="outline">
            <a href={signedUrl} target="_blank" rel="noopener noreferrer">
              <Download /> {docText(lang, "downloadSignedCopy")}
            </a>
          </Button>
        )}
      </div>
    );
  }
  async function submit() {
    if (!name.trim()) {
      toast.error(docText(lang, "enterFullName"));
      return;
    }
    if (options.length > 0 && !optionId) {
      toast.error(docText(lang, "chooseOptionRequired"));
      return;
    }
    if (!consent) {
      toast.error(docText(lang, "consentRequired"));
      return;
    }
    let signatureData: string;
    if (method === "typed") {
      try {
        signatureData = typedSignatureDataUrl(name.trim());
      } catch {
        toast.error(docText(lang, "signError"));
        return;
      }
    } else {
      if (!signature) {
        toast.error(docText(lang, "drawSignatureError"));
        return;
      }
      signatureData = toDataUrl(signature);
    }
    setBusy(true);
    try {
      await sign({
        data: {
          token,
          name: name.trim(),
          method,
          signature: signatureData,
          consent: true as const,
          optionId: options.length > 0 ? optionId : null,
        },
      });
      await qc.invalidateQueries({ queryKey: ["shared-proposal", token] });
      toast.success(docText(lang, "signedToast"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : docText(lang, "signError"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <OptionPicker options={options} selectedId={optionId} onSelect={setOptionId} lang={lang} />
      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <PenLine /> {docText(lang, "acceptAndSign")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{docText(lang, "signInstructions")}</p>
        <div className="mt-4 grid gap-4">
          <label className="grid gap-1 text-sm font-semibold">
            {docText(lang, "fullName")}
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={docText(lang, "fullNamePlaceholder")}
              maxLength={120}
              autoComplete="name"
            />
          </label>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={method === "drawn" ? "default" : "outline"}
              onClick={() => setMethod("drawn")}
            >
              {docText(lang, "drawSignatureTab")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={method === "typed" ? "default" : "outline"}
              onClick={() => setMethod("typed")}
            >
              {docText(lang, "typeSignatureTab")}
            </Button>
          </div>
          {method === "drawn" ? (
            <>
              <SignaturePad onUse={setSignature} lang={lang} />
              {signature && (
                <p className="text-sm font-medium text-primary">
                  {docText(lang, "signatureCaptured")}
                </p>
              )}
            </>
          ) : (
            <div className="grid gap-1">
              <span className="text-sm font-semibold">{docText(lang, "typeSignature")}</span>
              <p className="text-sm text-muted-foreground">{docText(lang, "typedSignatureHelp")}</p>
              {name.trim() && (
                <p className="rounded border border-border bg-white px-3 py-2 font-serif text-2xl italic text-[#13202b]">
                  {name.trim()}
                </p>
              )}
            </div>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-5 shrink-0"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>{consentLabel(lang, company.name, company.phone)}</span>
          </label>
          <Button
            onClick={() => {
              void submit();
            }}
            disabled={busy}
          >
            {busy ? <Loader2 className="animate-spin" /> : <PenLine />}{" "}
            {docText(lang, "signProposal")}
          </Button>
        </div>
      </div>
    </>
  );
}

function SharedProposal() {
  const { token } = Route.useParams();
  const { data } = useSuspenseQuery(sharedQuery(token));
  // The proposal's own language (migration 0098) drives the sign-off
  // chrome; the document itself is the PDF the roofer generated.
  const lang = parseDocumentLanguage(data?.language);
  return (
    <div className="min-h-screen bg-muted">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4">
          <CompanyBrand branding={data?.company} className="h-14" />
          {data?.company?.phone && (
            <Button asChild variant="outline">
              <a href={`tel:${data.company.phone.replace(/[^+\d]/g, "")}`}>
                <Phone /> {data.company.phone}
              </a>
            </Button>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4 sm:p-6">
        {data ? (
          <>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
              <h1 className="break-words text-2xl font-bold">{data.title}</h1>
              <Button asChild>
                <a href={data.url} target="_blank" rel="noopener noreferrer">
                  <Download /> {docText(lang, "openPdf")}
                </a>
              </Button>
            </div>
            <iframe
              src={data.url}
              title={data.title}
              className="h-[75dvh] w-full border border-border bg-card"
            />
            {data.financing && (
              <p className="mt-5 rounded-lg border border-border bg-card p-4 text-sm">
                <Landmark className="mr-2 inline size-4 text-primary" />
                {docText(lang, "financingAvailable")} {data.financing.lenderName}:{" "}
                {data.financing.termsText}
              </p>
            )}
            <SignOff
              token={token}
              signedName={data.signedName}
              signedAt={data.signedAt}
              signedOptionName={data.signedOptionName}
              signedOptionTotalCents={data.signedOptionTotalCents}
              signedUrl={data.signedUrl}
              options={data.options}
              lang={lang}
              company={data.company ?? { name: "", phone: null }}
            />
          </>
        ) : (
          <div className="py-20 text-center">
            <FileText className="mx-auto mb-4 size-10 text-muted-foreground" />
            <h1 className="text-2xl font-bold">{docText(lang, "proposalUnavailableTitle")}</h1>
            <p className="mt-3 text-muted-foreground">{docText(lang, "proposalUnavailableBody")}</p>
          </div>
        )}
      </main>
    </div>
  );
}
