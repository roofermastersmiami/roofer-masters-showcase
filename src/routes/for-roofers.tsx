import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Banknote,
  Check,
  ChevronsLeftRight,
  ClipboardList,
  CloudLightning,
  Columns3,
  FileText,
  Landmark,
  Nfc,
  Receipt,
  Ruler,
  ShieldCheck,
  Star,
  TrendingDown,
} from "lucide-react";
import aerialImg from "@/assets/metal-install-aerial.webp";
import proofImg from "@/assets/nc-finished-metal.webp";
import measureAerial from "@/assets/crm-measure-aerial.webp";
import measureSketch from "@/assets/crm-measure-sketch.webp";
import { SectionHeading } from "@/components/site/PageHero";
import { Reveal } from "@/components/site/Reveal";
import { PlanChecklist } from "@/components/PlanChecklist";
import { Button } from "@/components/ui/button";
import { pageMeta } from "@/lib/seo";
import { PLAN_CATALOG } from "@/lib/subscription";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/for-roofers")({
  head: () => ({
    meta: pageMeta(
      "CRM for Roofing Companies | Automatic Measurements, Proposals & Permits",
      "The Roofer Masters CRM: automatic roof measurements from an address, proposals in English or Spanish, permitting for 34 jurisdictions, draw-schedule invoicing and $5 bank payments. Plans from $79/mo — a monthly measurement allowance on every plan, unlimited on Scale.",
    ),
  }),
  component: ForRoofersPage,
});

// ---------------------------------------------------------------------------
// Motion helpers — IntersectionObserver + rAF only. Everything degrades to a
// static, fully readable page when JavaScript or motion is unavailable, and
// all parallax is switched off for prefers-reduced-motion.
// ---------------------------------------------------------------------------

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

function ParallaxImage({
  src,
  alt,
  className,
  strength = 0.08,
}: {
  src: string;
  alt: string;
  className?: string;
  strength?: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const wrap = wrapRef.current;
    const img = imgRef.current;
    if (!wrap || !img || reduced) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = wrap.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const progress = Math.max(-1, Math.min(1, (r.top + r.height / 2 - vh / 2) / vh));
      img.style.transform = `translateY(${(progress * strength * r.height).toFixed(1)}px) scale(1.18)`;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [reduced, strength]);

  return (
    <div ref={wrapRef} className={cn("relative overflow-hidden", className)}>
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading="lazy"
        className="absolute inset-0 size-full object-cover will-change-transform"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Motion video — a real job clip that stays silent and only moves when it
// should: eager clips (the hero) load immediately; the rest lazy-load and
// play only while on screen, and pause when scrolled away. For
// prefers-reduced-motion nothing is fetched and the poster frame stands in.
// ---------------------------------------------------------------------------

function MotionVideo({
  src,
  poster,
  label,
  className,
  eager = false,
}: {
  src: string;
  poster: string;
  label?: string;
  className?: string;
  eager?: boolean;
}) {
  const reduced = usePrefersReducedMotion();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [shouldLoad, setShouldLoad] = useState(eager);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || reduced || eager) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            setShouldLoad(true);
            v.play().catch(() => {});
          } else {
            v.pause();
          }
        }
      },
      { threshold: 0.25 },
    );
    io.observe(v);
    return () => io.disconnect();
  }, [reduced, eager]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || reduced || !shouldLoad) return;
    v.play().catch(() => {});
  }, [shouldLoad, reduced]);

  return (
    <video
      ref={videoRef}
      src={reduced || !shouldLoad ? undefined : src}
      poster={poster}
      autoPlay={eager && !reduced}
      muted
      loop
      playsInline
      preload={eager ? "metadata" : "none"}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={className}
    />
  );
}

// ---------------------------------------------------------------------------
// Count-up — a figure that ticks up to its final value the first time it
// scrolls into view. The server-rendered and final text are always the true
// figure; the animation is presentation only. Reduced motion (or no
// IntersectionObserver) shows the final value immediately.
// ---------------------------------------------------------------------------

const formatDollars = (n: number) => `$${n}`;

function CountUp({
  value,
  format,
  duration = 1100,
}: {
  value: number;
  format: (n: number) => string;
  duration?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const reduced = usePrefersReducedMotion();
  const [display, setDisplay] = useState(() => format(value));

  useEffect(() => {
    const el = ref.current;
    if (!el || reduced || typeof IntersectionObserver === "undefined") {
      setDisplay(format(value));
      return;
    }
    let raf = 0;
    let start = 0;
    let done = false;
    const io = new IntersectionObserver(
      (entries) => {
        if (done || !entries.some((e) => e.isIntersecting)) return;
        done = true;
        io.disconnect();
        const tick = (t: number) => {
          if (!start) start = t;
          const p = Math.min(1, (t - start) / duration);
          const eased = 1 - Math.pow(1 - p, 3);
          setDisplay(format(Math.round(value * eased)));
          if (p < 1) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      },
      { threshold: 0.4 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [reduced, value, duration, format]);

  return <span ref={ref}>{display}</span>;
}

// ---------------------------------------------------------------------------
// Pipeline progress — the automation story's connector line draws itself
// downward as the reader scrolls through the steps. Pure placement: the
// steps and their text are untouched. Reduced motion shows the line full.
// ---------------------------------------------------------------------------

function PipelineProgress() {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    if (reduced) {
      el.style.transform = "translateX(-50%) scaleY(1)";
      return;
    }
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = parent.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const total = Math.max(1, r.height - vh * 0.4);
      const p = Math.max(0, Math.min(1, (vh * 0.65 - r.top) / total));
      el.style.transform = `translateX(-50%) scaleY(${p.toFixed(3)})`;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [reduced]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      style={{ transform: "translateX(-50%) scaleY(0)" }}
      className="absolute bottom-6 left-[22px] top-2 w-0.5 origin-top bg-gradient-to-b from-primary via-primary/70 to-primary/30"
    />
  );
}

// ---------------------------------------------------------------------------
// The magic moment: one real address, before and after the CRM measures it.
// Aerial photo on one side, the measurement drawing the CRM produced on the
// other — same roof, same frame. Interaction runs through a native range
// input, so mouse, touch and keyboard all work and it stays accessible.
// ---------------------------------------------------------------------------

function MeasureSlider() {
  const [pos, setPos] = useState(50);
  const [touched, setTouched] = useState(false);
  return (
    <div className="relative mx-auto max-w-2xl select-none overflow-hidden rounded-3xl shadow-elegant ring-1 ring-navy-foreground/20 focus-within:ring-2 focus-within:ring-primary-glow">
      <img
        src={measureSketch}
        alt="The measurement drawing the CRM produced for the same roof — sections and ridge lines drawn over the aerial photo"
        className="absolute inset-0 size-full object-cover"
        draggable={false}
      />
      <img
        src={measureAerial}
        alt="Aerial photo of a roof — all the CRM starts with is the address"
        className="relative block aspect-[438/472] w-full object-cover"
        style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}
        draggable={false}
      />
      <span className="pointer-events-none absolute left-4 top-4 rounded-full bg-navy/80 px-3 py-1 text-xs font-bold text-navy-foreground backdrop-blur">
        The address
      </span>
      <span className="pointer-events-none absolute right-4 top-4 rounded-full bg-navy/80 px-3 py-1 text-xs font-bold text-navy-foreground backdrop-blur">
        The measurement
      </span>
      <div
        className="pointer-events-none absolute inset-y-0 z-10"
        style={{ left: `${pos}%` }}
        aria-hidden="true"
      >
        <div className="absolute inset-y-0 -left-px w-0.5 bg-white shadow-[0_0_12px_rgba(0,0,0,0.45)]" />
        <div
          className={cn(
            "absolute top-1/2 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white shadow-elegant ring-1 ring-black/10",
            !touched && "animate-pulse-ring",
          )}
        >
          <ChevronsLeftRight className="size-5 text-primary" />
        </div>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={0.1}
        value={pos}
        onChange={(e) => {
          setPos(Number(e.target.value));
          setTouched(true);
        }}
        aria-label="Drag to reveal the measurement drawing over the aerial photo"
        className="absolute inset-0 z-20 h-full w-full cursor-ew-resize appearance-none bg-transparent opacity-0 [touch-action:pan-y]"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

const FEATURES = [
  {
    icon: Ruler,
    title: "Measurements from an address",
    text: "Type any address and get a full measurement report — drawing, sections and totals — before you ever visit the house.",
  },
  {
    icon: ShieldCheck,
    title: "Cross-checked against Google",
    text: "Every measurement is checked against Google's roof data. When the two disagree, the report is flagged for a second look instead of going out wrong.",
  },
  {
    icon: FileText,
    title: "Proposals in minutes",
    text: "Your assemblies, your rates, your templates — turned into a clean customer proposal in English or Spanish, ready to send and sign.",
  },
  {
    icon: Landmark,
    title: "Permitting built in",
    text: "34 jurisdictions with the Notice of Commencement, HVHZ nailing affidavit and permit packet filled from the job — plus a radar for the permits around you.",
  },
  {
    icon: Receipt,
    title: "Invoicing with draw schedules",
    text: "Deposit, materials delivered, dry-in, final — invoices follow the draws, send themselves when email is on, and remind at due date, +7 and +14.",
  },
  {
    icon: Banknote,
    title: "$5 bank payments",
    text: "Collect by bank instead of card: $5 flat per payment instead of about $870 in card fees on a $30,000 roof. Connect your own GoCardless account and payments settle to your bank.",
  },
  {
    icon: Nfc,
    title: "Tap to Pay on phones",
    text: "Tap-to-pay for iPhone and Android is part of the platform's payment layer — in-person card payments recorded against the right invoice automatically.",
  },
  {
    icon: Columns3,
    title: "Leads board",
    text: "Every call-back request, quote and contact form lands on one board, and each lead moves from New to Won with nothing falling through the cracks.",
  },
  {
    icon: ClipboardList,
    title: "Crew day sheet & calendar",
    text: "Each crew starts the day with one sheet — jobs, addresses, notes — while the whole company works from a single shared calendar.",
  },
  {
    icon: Star,
    title: "Review requests in one tap",
    text: "When a job wraps up, send the customer a review request in one tap and watch the five-star reviews build your ranking.",
  },
  {
    icon: CloudLightning,
    title: "Storm follow-ups",
    text: "After a storm, the CRM lines up follow-ups with your past customers — the roofs you already installed are the first place to look for work.",
  },
  {
    icon: TrendingDown,
    title: "Supplier price watch",
    text: "Your materials catalog watches itself: price moves of 5% or more get flagged, and prices nobody has checked in 90 days are marked stale.",
  },
];

const PIPELINE = [
  {
    title: "You type the address",
    text: "One line, typed once. It is the only manual step in the entire chain — everything below happens because of it.",
    chip: "You do this one",
    yours: true,
  },
  {
    title: "The roof measures itself",
    text: "The server draws the roof from laser and aerial data — sections, pitches and totals — and cross-checks the result against Google. A full measurement typically takes about 15–35 minutes of computer time, depending on the property. None of it is your time.",
    chip: "Runs by itself",
    yours: false,
  },
  {
    title: "Pricing & materials calculate themselves",
    text: "Your assemblies and installed rates turn the measurement into quantities and a price — no spreadsheet, no calculator, no re-measuring at the desk.",
    chip: "Runs by itself",
    yours: false,
  },
  {
    title: "The proposal builds itself",
    text: "A clean customer proposal, in English or Spanish, ready to review, send and sign — assembled from the measurement you just watched happen.",
    chip: "Runs by itself",
    yours: false,
  },
  {
    title: "The permit packet fills itself",
    text: "Jurisdiction forms, the Notice of Commencement and the nailing affidavit, filled from the job's own data. You review minutes of paperwork instead of assembling hours of it.",
    chip: "Runs by itself",
    yours: false,
  },
  {
    title: "The invoice & draws schedule themselves",
    text: "Deposit, materials, dry-in, final — the invoice follows the draws, sends itself, reminds the customer when it's due, and issues the receipt when the money lands.",
    chip: "Runs by itself",
    yours: false,
  },
];

const TIME_SAVED: { task: string; byHand: string; withCrm: string }[] = [
  {
    task: "Roof measurement",
    byHand:
      "Typically 1–2 hours on site with a ladder and tape — plus the drive — or a 1–2 day wait for an ordered report.",
    withCrm:
      "Runs by itself on the server, about 15–35 minutes of computer time. Your time: essentially zero.",
  },
  {
    task: "Proposal building",
    byHand:
      "Typically about an hour at the desk per quote — measuring notes, spreadsheets, typing it up.",
    withCrm:
      "Built automatically from the measurement and your rates. Your time: a few minutes to review and send.",
  },
  {
    task: "Permitting paperwork",
    byHand: "Typically hours of forms for every permit — the same job data typed again and again.",
    withCrm: "The packet is filled from the job. Your time: minutes of review before you file.",
  },
  {
    task: "Invoicing, reminders & receipts",
    byHand:
      "Evenings spent sending invoices, chasing late payments and writing receipts one at a time.",
    withCrm:
      "Draws are scheduled, reminders go out at due date, +7 and +14, and receipts issue themselves. Your time: zero.",
  },
];

const COMPARISON: {
  label: string;
  roofr: string;
  roofSnap: string;
  ours?: string;
  oursLines?: string[];
}[] = [
  {
    label: "Monthly plans",
    roofr: "$109–$349/mo",
    roofSnap: "$105/mo per user — $52–$78 per user on annual billing",
    ours: "$79–$249/mo",
  },
  {
    label: "Measurements included",
    roofr: "None — every report costs extra",
    roofSnap: "Draw-it-yourself is unlimited — but you do the drawing",
    oursLines: [
      "Starter — $79/mo · 3 measurements included / month",
      "Pro — $149/mo · 8 measurements included / month",
      "Scale — $249/mo · unlimited measurements",
    ],
  },
  {
    label: "Extra measurements",
    roofr: "A per-report fee on every roof, from the first one",
    roofSnap: "Ordered reports $10–$37 each for subscribers — $13–$55 pay-as-you-go",
    ours: "$15 each past your allowance — and never on Scale",
  },
];

// Plan contents live in PLAN_CATALOG (src/lib/subscription.ts) — the same
// definitions the in-CRM Plan & billing page renders, so the two surfaces
// can never drift. Only the presentation flags live here.
const PLAN_PRESENTATION: Record<string, { featured: boolean; badge: string | null }> = {
  starter: { featured: false, badge: null },
  pro: { featured: true, badge: "New accounts start here — 30-day trial" },
  scale: { featured: false, badge: null },
};

function ForRoofersPage() {
  const reduced = usePrefersReducedMotion();
  const heroWrapRef = useRef<HTMLDivElement>(null);
  const heroMediaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const wrap = heroWrapRef.current;
    const media = heroMediaRef.current;
    if (!wrap || !media || reduced) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = wrap.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const progress = Math.max(0, Math.min(1, -r.top / vh));
      media.style.transform = `translateY(${(progress * 64).toFixed(1)}px) scale(1.12)`;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [reduced]);

  return (
    <>
      {/* Hero — video-led: a real drone flyover plays behind the headline,
          with the poster's still frame (and the navy gradient) keeping the
          type legible. Reduced motion never fetches the clip. */}
      <section className="relative isolate overflow-hidden bg-navy text-navy-foreground">
        <div ref={heroWrapRef} className="absolute inset-0 -z-10 overflow-hidden">
          <div ref={heroMediaRef} className="absolute inset-0 will-change-transform">
            <MotionVideo
              eager
              src="/videos/drone-flyover.mp4"
              poster="/videos/flyover-poster.webp"
              className="size-full object-cover"
            />
          </div>
        </div>
        <div className="bg-gradient-hero absolute inset-0 -z-10" />
        <div className="mx-auto max-w-7xl px-4 pb-20 pt-24 sm:px-6 md:pb-32 md:pt-36">
          <p className="eyebrow animate-fade-up text-primary-glow">Roofer Masters CRM</p>
          <h1
            className="animate-fade-up mt-5 max-w-4xl text-5xl font-black leading-[1.01] sm:text-6xl md:text-7xl"
            style={{ animationDelay: "90ms" }}
          >
            Enter an address.{" "}
            <span className="text-gradient-primary">
              Get the measurement, the price and the proposal.
            </span>
          </h1>
          <p
            className="animate-fade-up mt-6 max-w-2xl text-lg leading-relaxed text-navy-foreground/85 sm:text-xl"
            style={{ animationDelay: "180ms" }}
          >
            The CRM turns one address into a measured roof, a priced proposal and a permit-ready
            packet — automatically, while you're still on the phone with the homeowner.
          </p>
          <div
            className="animate-fade-up mt-9 flex flex-col gap-3 sm:flex-row"
            style={{ animationDelay: "270ms" }}
          >
            <Button asChild variant="light" size="xl">
              <Link to="/auth">
                Create your account <ArrowRight />
              </Link>
            </Button>
            <Button asChild variant="outlineLight" size="xl">
              <a href="#pricing">See pricing</a>
            </Button>
          </div>
          <p
            className="animate-fade-up mt-5 text-sm text-navy-foreground/70"
            style={{ animationDelay: "360ms" }}
          >
            Every new account starts with a 30-day Pro trial — 3 roof measurements included.
          </p>
        </div>
      </section>

      {/* Features */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 md:py-28">
        <Reveal>
          <SectionHeading
            eyebrow="What it does"
            title="The office work, done for you"
            align="center"
          >
            Everything between the phone call and the paid invoice — in one workspace, built for
            roofing companies.
          </SectionHeading>
        </Reveal>
        <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, text }, i) => (
            <Reveal
              key={title}
              delay={(i % 3) * 90}
              className="rounded-2xl border border-border bg-card p-6 shadow-card"
            >
              <Icon className="size-9 text-primary" />
              <h3 className="mt-4 text-xl font-extrabold text-foreground">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{text}</p>
            </Reveal>
          ))}
        </div>
        <p className="mt-10 text-center text-sm text-muted-foreground">
          Also inside: an Acrobat-style PDF editor for contracts and packets, automatic customer
          receipts, and a nightly export of your own data.
        </p>
      </section>

      {/* The magic moment — the slider */}
      <section className="bg-gradient-navy py-20 text-navy-foreground md:py-28">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <SectionHeading light align="center" eyebrow="The magic moment" title="Drag it.">
              This is a real measurement this CRM produced — the aerial photo it started with on one
              side, the measured drawing on the other. Sections, pitches and totals, before anyone
              climbs a ladder.
            </SectionHeading>
          </Reveal>
          <Reveal className="mt-12">
            <MeasureSlider />
          </Reveal>
          <p className="mt-6 text-center text-sm text-navy-foreground/60">
            Drag the handle — or tap the slider and use your arrow keys.
          </p>
        </div>
      </section>

      {/* The automation — sticky scroll story */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 md:py-28 lg:grid lg:grid-cols-[1fr_1.15fr] lg:gap-16">
        <div className="lg:sticky lg:top-24 lg:self-start">
          <Reveal>
            <SectionHeading
              eyebrow="The automation"
              title="You type an address. The office work does itself."
            >
              Watch the chain: one typed address sets off the measurement, the pricing, the
              proposal, the permit packet and the invoice — with zero hands in between.
            </SectionHeading>
          </Reveal>
          <ParallaxImage
            src={aerialImg}
            alt="Aerial view of a metal roof installation in progress"
            className="mt-10 aspect-[4/3] rounded-3xl shadow-elegant"
            strength={0.06}
          />
        </div>
        <div className="relative mt-14 lg:mt-2">
          <div
            className="absolute bottom-6 left-[22px] top-2 w-px bg-gradient-to-b from-primary/50 via-border to-transparent"
            aria-hidden="true"
          />
          <PipelineProgress />
          {PIPELINE.map((step, i) => (
            <Reveal key={step.title} delay={i * 110} className="relative flex gap-5 pb-8 last:pb-0">
              <span
                className={
                  step.yours
                    ? "z-10 flex size-11 shrink-0 items-center justify-center rounded-full bg-gradient-primary text-base font-black text-primary-foreground shadow-elegant"
                    : "z-10 flex size-11 shrink-0 items-center justify-center rounded-full border border-border bg-card text-base font-black text-primary shadow-card"
                }
              >
                {i + 1}
              </span>
              <div className="flex-1 rounded-2xl border border-border bg-card p-6 shadow-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-extrabold text-foreground">{step.title}</h3>
                  <span
                    className={
                      step.yours
                        ? "rounded-full bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary"
                        : "rounded-full bg-accent px-2.5 py-1 text-xs font-bold text-accent-foreground"
                    }
                  >
                    {step.chip}
                  </span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.text}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* Time saved */}
      <section className="bg-gradient-steel py-20 md:py-28">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <SectionHeading eyebrow="Time saved" title="By hand, or by itself" align="center">
              Typical numbers, honestly framed — every company's week looks different, but the
              measuring and paperwork time goes to the server either way.
            </SectionHeading>
          </Reveal>
          <div className="mx-auto mt-12 max-w-5xl overflow-hidden rounded-3xl border border-border bg-card shadow-card">
            <div className="hidden grid-cols-[1fr_1fr_1fr] gap-px border-b border-border bg-border md:grid">
              <div className="bg-card px-6 py-4 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                The work
              </div>
              <div className="bg-card px-6 py-4 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                By hand
              </div>
              <div className="bg-card px-6 py-4 text-xs font-bold uppercase tracking-wider text-primary">
                With this CRM
              </div>
            </div>
            {TIME_SAVED.map((row, i) => (
              <Reveal
                key={row.task}
                delay={i * 60}
                className="grid gap-4 border-b border-border px-6 py-6 last:border-b-0 md:grid-cols-[1fr_1fr_1fr] md:gap-6"
              >
                <h3 className="font-extrabold text-foreground">{row.task}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  <span className="mb-1 block text-xs font-bold uppercase tracking-wider md:hidden">
                    By hand
                  </span>
                  {row.byHand}
                </p>
                <p className="flex items-start gap-2 text-sm font-medium leading-relaxed text-foreground">
                  <Check className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span>
                    <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-primary md:hidden">
                      With this CRM
                    </span>
                    {row.withCrm}
                  </span>
                </p>
              </Reveal>
            ))}
          </div>
          <Reveal className="relative mx-auto mt-8 max-w-5xl overflow-hidden rounded-3xl bg-gradient-navy px-6 py-8 text-navy-foreground shadow-elegant sm:px-10">
            <div className="grid-lines pointer-events-none absolute inset-0" />
            <p className="relative text-base leading-relaxed sm:text-lg">
              <span className="font-black">Worked example:</span> five quotes a week, each taking a
              typical 1–2 hours to measure by hand plus about an hour to build the proposal — that's
              roughly <span className="font-black text-primary-glow">10–15 hours a week</span> the
              CRM hands back to selling and installing. Your numbers will vary; the server does the
              work either way.
            </p>
          </Reveal>
        </div>
      </section>

      {/* Comparison vs Roofr and RoofSnap */}
      <section className="bg-gradient-navy py-20 text-navy-foreground md:py-28">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <SectionHeading
              light
              align="center"
              eyebrow="The comparison"
              title="Bundled, not metered"
            >
              Roofr charges for the subscription and then again for every measurement report, from
              the very first roof. RoofSnap charges per user — and the reports its team draws for
              you still cost extra on top. Here, every plan starts with a bundle of measurements
              each month — and the top plan doesn't count at all.
            </SectionHeading>
          </Reveal>
          <div className="mx-auto mt-12 grid max-w-6xl gap-5 lg:grid-cols-3">
            <Reveal className="rounded-2xl border border-navy-foreground/10 bg-navy-foreground/5 p-7 backdrop-blur">
              <h3 className="text-lg font-extrabold text-navy-foreground/80">Roofr</h3>
              <dl className="mt-5 space-y-4">
                {COMPARISON.map((row) => (
                  <div key={row.label}>
                    <dt className="text-xs font-bold uppercase tracking-wider text-navy-foreground/50">
                      {row.label}
                    </dt>
                    <dd className="mt-1 font-semibold text-navy-foreground/85">{row.roofr}</dd>
                  </div>
                ))}
              </dl>
            </Reveal>
            <Reveal
              delay={60}
              className="rounded-2xl border border-navy-foreground/10 bg-navy-foreground/5 p-7 backdrop-blur"
            >
              <h3 className="text-lg font-extrabold text-navy-foreground/80">RoofSnap</h3>
              <dl className="mt-5 space-y-4">
                {COMPARISON.map((row) => (
                  <div key={row.label}>
                    <dt className="text-xs font-bold uppercase tracking-wider text-navy-foreground/50">
                      {row.label}
                    </dt>
                    <dd className="mt-1 font-semibold text-navy-foreground/85">{row.roofSnap}</dd>
                  </div>
                ))}
              </dl>
            </Reveal>
            <Reveal
              delay={120}
              className="rounded-2xl border border-primary-glow/40 bg-navy-foreground/10 p-7 shadow-glow backdrop-blur"
            >
              <h3 className="text-lg font-extrabold">Roofer Masters CRM</h3>
              <dl className="mt-5 space-y-4">
                {COMPARISON.map((row) => (
                  <div key={row.label}>
                    <dt className="text-xs font-bold uppercase tracking-wider text-navy-foreground/50">
                      {row.label}
                    </dt>
                    <dd className="mt-1 font-semibold">
                      {row.oursLines ? (
                        <ul className="space-y-1.5">
                          {row.oursLines.map((line) => (
                            <li key={line} className="flex items-start gap-2">
                              <Check className="mt-0.5 size-4 shrink-0 text-primary-glow" />
                              {line}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="flex items-start gap-2">
                          <Check className="mt-0.5 size-4 shrink-0 text-primary-glow" />
                          {row.ours}
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </Reveal>
          </div>
          <p className="mx-auto mt-8 max-w-6xl text-center text-xs text-navy-foreground/50">
            Roofr and RoofSnap prices are from their public pricing pages, checked December 2026.
            RoofSnap subscriptions are billed per user; its unlimited measurements are
            draw-it-yourself, and reports its team measures for you are priced per report.
          </p>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="mx-auto max-w-7xl scroll-mt-24 px-4 py-20 sm:px-6 md:py-28">
        <Reveal>
          <SectionHeading eyebrow="Pricing" title="One price. Honest allowances." align="center">
            Starter is $79/mo with 3 measurements included each month, Pro is $149/mo with 8
            included, and Scale is $249/mo with unlimited measurements. Past the included amount,
            extra measurements are $15 each, and only ever on Starter and Pro.
          </SectionHeading>
        </Reveal>
        <div className="mt-12 grid items-stretch gap-5 lg:grid-cols-3">
          {PLAN_CATALOG.map((plan, i) => {
            const presentation = PLAN_PRESENTATION[plan.id] ?? { featured: false, badge: null };
            return (
              <Reveal
                key={plan.id}
                delay={i * 90}
                className={
                  presentation.featured
                    ? "relative flex flex-col rounded-3xl border-2 border-primary bg-card p-8 shadow-elegant"
                    : "relative flex flex-col rounded-3xl border border-border bg-card p-8 shadow-card"
                }
              >
                {presentation.badge && (
                  <span className="absolute -top-3.5 left-8 rounded-full bg-gradient-primary px-3 py-1 text-xs font-bold text-primary-foreground shadow-elegant">
                    {presentation.badge}
                  </span>
                )}
                <h3 className="text-xl font-extrabold text-foreground">{plan.name}</h3>
                <p className="mt-3 text-5xl font-black text-foreground">
                  <CountUp value={plan.monthlyPriceCents / 100} format={formatDollars} />
                  <span className="text-lg font-bold text-muted-foreground">/mo</span>
                </p>
                <p className="mt-4 leading-relaxed text-muted-foreground">{plan.audience}</p>
                <div className="mt-5 flex-1">
                  <PlanChecklist plan={plan} />
                </div>
                <Button
                  asChild
                  variant={presentation.featured ? "hero" : "outline"}
                  size="lg"
                  className="mt-7 h-12 rounded-xl"
                >
                  <Link to="/auth">
                    Create your account <ArrowRight />
                  </Link>
                </Button>
              </Reveal>
            );
          })}
        </div>
        <p className="mt-8 text-center text-sm text-muted-foreground">
          New accounts start on a 30-day Pro trial. Allowances reset every month — Scale never
          counts at all.
        </p>
      </section>

      {/* Proof */}
      <section className="mx-auto grid max-w-7xl items-center gap-12 px-4 pb-20 sm:px-6 md:pb-28 lg:grid-cols-2">
        <Reveal className="order-2 lg:order-1">
          <ParallaxImage
            src={proofImg}
            alt="A finished metal roof installed by Roofer Masters, the company behind the CRM"
            className="aspect-[4/3] rounded-3xl shadow-elegant"
            strength={0.06}
          />
        </Reveal>
        <Reveal delay={120} className="order-1 lg:order-2">
          <SectionHeading
            eyebrow="Why we built it"
            title="Built by roofers, not a software company"
          />
          <div className="mt-6 space-y-4 text-base leading-relaxed text-muted-foreground sm:text-lg">
            <p>
              Roofer Masters is a working roofing company in South Florida. This CRM runs our own
              jobs every day — the same leads board, the same measurements, the same proposals and
              permit packets your company gets.
            </p>
            <p>
              We built it because the tools on the market charged a subscription, charged again for
              every measurement report, and still left the office work — permits, draws, follow-ups
              — on paper. So we built the one we actually wanted to run a roofing company on, and
              now other roofers can run on it too.
            </p>
          </div>
        </Reveal>
      </section>

      {/* Final CTA */}
      <section className="px-4 pb-16 sm:px-6 md:pb-24">
        <Reveal className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-gradient-navy px-6 py-14 text-center text-navy-foreground shadow-elegant sm:px-12 md:py-20">
          <div className="grid-lines pointer-events-none absolute inset-0" />
          <div className="relative">
            <p className="eyebrow text-primary-glow">Roofer Masters CRM</p>
            <h2 className="mx-auto mt-4 max-w-3xl text-3xl font-black leading-tight sm:text-5xl">
              Run your roofing company from one place.
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-navy-foreground/75">
              Create your account, set up your company, and measure your first roof — starting with
              a 30-day Pro trial.
            </p>
            <div className="mt-8 flex justify-center">
              <Button asChild variant="light" size="xl">
                <Link to="/auth">
                  Create your account <ArrowRight />
                </Link>
              </Button>
            </div>
          </div>
        </Reveal>
      </section>
    </>
  );
}
