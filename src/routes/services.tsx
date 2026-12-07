import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, Phone } from "lucide-react";
import heroImg from "@/assets/service-metal.webp";
import galleryMetalTopdown from "@/assets/gallery-metal-topdown.webp";
import galleryNcDrone from "@/assets/gallery-nc-drone.webp";
import galleryBasesheetDrone from "@/assets/gallery-basesheet-drone.webp";
import { PageHero } from "@/components/site/PageHero";
import { Reveal } from "@/components/site/Reveal";
import { CtaBand } from "@/components/site/CtaBand";
import { Button } from "@/components/ui/button";
import { BUSINESS, SERVICES } from "@/lib/site";
import { pageMeta } from "@/lib/seo";

export const Route = createFileRoute("/services")({
  head: () => ({
    meta: pageMeta(
      "Roofing Services Miami-Dade & Broward | Metal, Tile, Shingle, Flat | Roofer Masters",
      "Metal roof installation in Homestead, tile and shingle roofing, TPO and hot mop flat roofs, roof replacement, roof repairs and seamless gutters across Miami-Dade and Broward.",
    ),
  }),
  component: ServicesPage,
});

function ServicesPage() {
  return (
    <>
      <PageHero eyebrow="Our services" title="Every roof type. One master crew." image={heroImg}>
        Metal, tile, shingle and flat roofs, plus replacements, repairs and gutters, all installed
        to South Florida's toughest building codes.
      </PageHero>

      <nav
        aria-label="Services"
        className="sticky top-[4.5rem] z-30 border-b border-border bg-card/95 backdrop-blur lg:top-20"
      >
        <div className="no-scrollbar mx-auto flex max-w-7xl gap-2 overflow-x-auto px-4 py-3 sm:px-6">
          {SERVICES.map((s) => (
            <a
              key={s.slug}
              href={`#${s.slug}`}
              className="whitespace-nowrap rounded-full border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:border-primary hover:text-primary"
            >
              {s.name}
            </a>
          ))}
        </div>
      </nav>

      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        {SERVICES.map((s, i) => (
          <section
            key={s.slug}
            id={s.slug}
            className="grid scroll-mt-40 items-center gap-10 border-b border-border py-16 last:border-0 md:py-24 lg:grid-cols-2 lg:gap-16"
          >
            <Reveal className={i % 2 ? "lg:order-2" : ""}>
              <div className="relative">
                <img
                  src={s.image}
                  alt={`${s.name} project by Roofer Masters in South Florida`}
                  loading="lazy"
                  className="aspect-[4/3] w-full rounded-3xl object-cover shadow-elegant"
                />
                <span className="absolute left-4 top-4 rounded-full bg-card/95 px-4 py-1.5 font-display text-sm font-extrabold text-primary shadow-card">
                  0{i + 1}
                </span>
              </div>
            </Reveal>
            <Reveal delay={100}>
              <p className="eyebrow text-primary">Service 0{i + 1}</p>
              <h2 className="mt-3 text-3xl font-black text-foreground sm:text-4xl md:text-5xl">
                {s.name}
              </h2>
              <p className="mt-5 text-base leading-relaxed text-muted-foreground sm:text-lg">
                {s.description}
              </p>
              <ul className="mt-6 grid gap-3 sm:grid-cols-2">
                {s.benefits.map((b) => (
                  <li
                    key={b}
                    className="flex items-start gap-3 rounded-xl bg-accent/60 p-3 text-sm font-semibold text-foreground"
                  >
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
                      <Check className="size-3.5" />
                    </span>
                    {b}
                  </li>
                ))}
              </ul>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Button asChild variant="hero" size="xl">
                  <Link to="/contact" search={{ service: s.name }}>
                    Get a {(s.name.split(/ [,(]/)[0] ?? s.name).toLowerCase()} quote
                  </Link>
                </Button>
                <Button asChild variant="outline" size="xl">
                  <a href={BUSINESS.phoneHref}>
                    <Phone /> {BUSINESS.phoneDisplay}
                  </a>
                </Button>
              </div>
            </Reveal>
          </section>
        ))}
      </div>

      <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 md:pb-28">
        <p className="eyebrow text-primary">From the drone</p>
        <h2 className="mt-3 text-3xl font-black text-foreground sm:text-4xl">
          Our roofs, seen from above
        </h2>
        <div className="mt-10 grid gap-5 md:grid-cols-3">
          {[
            {
              src: galleryMetalTopdown,
              alt: "Finished charcoal standing-seam metal roof seen straight down from a drone",
              caption: "Finished standing-seam metal, drone top-down",
            },
            {
              src: galleryBasesheetDrone,
              alt: "Crew fastening nailed base sheet across a full roof deck, drone view",
              caption: "Base sheet going down before the new roof",
            },
            {
              src: galleryNcDrone,
              alt: "Finished brown standing-seam metal roof on a new-construction home, drone view",
              caption: "New-construction metal roof, finished",
            },
          ].map((p, i) => (
            <Reveal key={p.src} delay={i * 100}>
              <figure>
                <img
                  src={p.src}
                  alt={p.alt}
                  loading="lazy"
                  className="aspect-[4/3] w-full rounded-3xl object-cover shadow-elegant"
                />
                <figcaption className="mt-2 text-sm font-semibold text-muted-foreground">
                  {p.caption}
                </figcaption>
              </figure>
            </Reveal>
          ))}
        </div>
        <Link to="/gallery" className="mt-8 inline-block font-bold text-primary">
          See the full gallery →
        </Link>
      </section>

      <CtaBand title="Not sure which roof is right for you?" />
    </>
  );
}
