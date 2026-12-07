import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Play, X } from "lucide-react";
import heroImg from "@/assets/hero-metal-roof.webp";
import beforeMetal from "@/assets/before-metal.webp";
import beforeShingle from "@/assets/before-shingle.webp";
import ncFinished from "@/assets/nc-finished-metal.webp";
import ncDarkFinished from "@/assets/nc-dark-metal-finished.webp";
import metalInstallAerial from "@/assets/metal-install-aerial.webp";
import metalValley from "@/assets/metal-valley-detail.webp";
import tileWork from "@/assets/tile-work-detail.webp";
import droneTile from "@/assets/gallery-drone-tile.webp";
import crewImg from "@/assets/about-crew.webp";
import reelImg from "@/assets/reel-underlayment.webp";
import metalImg from "@/assets/service-metal.webp";
import galleryMetalTopdown from "@/assets/gallery-metal-topdown.webp";
import galleryNcDrone from "@/assets/gallery-nc-drone.webp";
import galleryBasesheetDrone from "@/assets/gallery-basesheet-drone.webp";
import galleryShingleInstall from "@/assets/gallery-shingle-install.webp";
import tileImg from "@/assets/service-tile.webp";
import shingleImg from "@/assets/service-shingle.webp";
import flatImg from "@/assets/service-flat.webp";
import replacementImg from "@/assets/service-replacement.webp";
import repairsImg from "@/assets/service-repairs.webp";
import guttersImg from "@/assets/service-gutters.webp";
import { PageHero, SectionHeading } from "@/components/site/PageHero";
import { Reveal } from "@/components/site/Reveal";
import { BeforeAfter } from "@/components/site/BeforeAfter";
import { CtaBand } from "@/components/site/CtaBand";
import { InstagramIcon, SocialLinks, TikTokIcon } from "@/components/site/SocialIcons";
import { BUSINESS } from "@/lib/site";
import { pageMeta } from "@/lib/seo";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/gallery")({
  head: () => ({
    meta: pageMeta(
      "Our Work | Roofing Project Gallery Miami-Dade & Broward | Roofer Masters",
      "Drone shots of finished roofs, before-and-after transformations, tear-offs and installations from Roofer Masters projects across Homestead, Miami and Broward County.",
    ),
  }),
  component: GalleryPage,
});

type Cat = "All" | "Drone shots" | "Finished roofs" | "Tear-offs" | "Installations";
const CATS: Cat[] = ["All", "Drone shots", "Finished roofs", "Tear-offs", "Installations"];

const PHOTOS: {
  src: string;
  alt: string;
  cat: Exclude<Cat, "All">;
  tall?: boolean;
  wide?: boolean;
}[] = [
  {
    src: heroImg,
    alt: "Drone aerial of a finished silver standing-seam metal roof",
    cat: "Drone shots",
    wide: true,
  },
  {
    src: droneTile,
    alt: "Flat roof installation in progress, base sheet and underlayment going down",
    cat: "Installations",
  },
  {
    src: replacementImg,
    alt: "Crew tearing off an old shingle roof, drone view",
    cat: "Tear-offs",
  },
  {
    src: reelImg,
    alt: "Roof deck covered in pink underlayment, seen from above",
    cat: "Installations",
    tall: true,
  },
  {
    src: tileImg,
    alt: "Finished terracotta barrel tile roof with new tiles set in",
    cat: "Finished roofs",
  },
  {
    src: metalImg,
    alt: "Finished dark standing-seam metal roof and valley",
    cat: "Finished roofs",
  },
  {
    src: flatImg,
    alt: "Finished white flat roof and metal roof on the same home, drone view",
    cat: "Drone shots",
  },
  {
    src: shingleImg,
    alt: "Finished architectural shingle roof, drone view",
    cat: "Finished roofs",
    wide: true,
  },
  {
    src: repairsImg,
    alt: "Sealing a roof jack with elastomeric coating on a tile roof",
    cat: "Installations",
  },
  { src: guttersImg, alt: "New seamless white gutters and downspout", cat: "Finished roofs" },
  {
    src: crewImg,
    alt: "The Roofer Masters crew working across a stripped roof deck, drone view",
    cat: "Installations",
  },
  {
    src: ncFinished,
    alt: "Finished brown standing-seam metal roof on a new-construction home, drone view",
    cat: "Drone shots",
    wide: true,
  },
  {
    src: metalInstallAerial,
    alt: "White standing-seam metal roof going on over pink underlayment, drone view",
    cat: "Installations",
  },
  {
    src: metalValley,
    alt: "Hand-folded valley flashing on a brown standing-seam metal roof",
    cat: "Installations",
    tall: true,
  },
  {
    src: tileWork,
    alt: "Tile replacement work in progress on a barrel tile roof",
    cat: "Installations",
  },
  {
    src: galleryMetalTopdown,
    alt: "Finished charcoal standing-seam metal roof seen straight down from a drone",
    cat: "Drone shots",
    wide: true,
  },
  {
    src: galleryNcDrone,
    alt: "Finished brown standing-seam metal roof on a new-construction home, drone view",
    cat: "Drone shots",
  },
  {
    src: galleryBasesheetDrone,
    alt: "Crew fastening nailed base sheet across a full roof deck, drone view",
    cat: "Installations",
    wide: true,
  },
  {
    src: galleryShingleInstall,
    alt: "Shingle bundles staged on a nailed-down base sheet deck, ready to install",
    cat: "Installations",
    tall: true,
  },
];

const REELS: {
  poster: string;
  title: string;
  platform: "instagram" | "tiktok";
  video?: string;
}[] = [
  {
    video: "/videos/reel-tearoff.mp4",
    poster: "/videos/reel-tearoff-poster.webp",
    title: "Tear-off day: old shingles coming up",
    platform: "instagram",
  },
  {
    video: "/videos/reel-wash.mp4",
    poster: "/videos/reel-wash-poster.webp",
    title: "Final wash on a new standing-seam roof",
    platform: "tiktok",
  },
  { poster: reelImg, title: "Dry-in day: underlayment going down", platform: "instagram" },
  { poster: droneTile, title: "Drone reveal: finished flat roof", platform: "tiktok" },
];

function GalleryPage() {
  const [cat, setCat] = useState<Cat>("All");
  const [lightbox, setLightbox] = useState<number | null>(null);
  const photos = PHOTOS.filter((p) => cat === "All" || p.cat === cat);

  return (
    <>
      <PageHero eyebrow="Our work" title="Roofs we're proud to put our name on" image={droneTile}>
        Job photos, drone shots and behind-the-scenes from @roofermasters on Instagram, Facebook and
        TikTok.
      </PageHero>

      {/* Before & after */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 md:py-24">
        <SectionHeading eyebrow="Before & after" title="Slide to see the difference" />
        <div className="mt-10 grid gap-8 md:grid-cols-2">
          <Reveal>
            <BeforeAfter
              before={beforeMetal}
              after={ncFinished}
              alt="new-construction home: pink underlayment and first metal panels, then the finished brown standing-seam roof"
              caption="New construction · underlayment to finished metal roof"
            />
          </Reveal>
          <Reveal delay={120}>
            <BeforeAfter
              before={beforeShingle}
              after={ncDarkFinished}
              alt="new-construction metal roof with panels still going on, then the finished dark standing-seam roof"
              caption="New construction · panels going on to finished metal roof"
            />
          </Reveal>
        </div>
      </section>

      {/* Reels */}
      <section className="bg-gradient-navy py-16 text-navy-foreground md:py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
            <SectionHeading light eyebrow="Reels" title="The crew at work">
              Short videos from the job site. Follow @roofermasters for new ones every week.
            </SectionHeading>
            <SocialLinks iconClass="text-navy-foreground" />
          </div>
          <div className="no-scrollbar -mx-4 mt-10 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-4 md:px-0">
            {REELS.map((r, i) => {
              const href =
                r.platform === "instagram" ? BUSINESS.socials.instagram : BUSINESS.socials.tiktok;
              const Icon = r.platform === "instagram" ? InstagramIcon : TikTokIcon;
              const cardClass =
                "group relative block aspect-[9/16] overflow-hidden rounded-2xl bg-charcoal shadow-elegant";
              return (
                <Reveal
                  key={r.title}
                  delay={i * 90}
                  className="w-[62%] shrink-0 snap-center sm:w-[40%] md:w-auto"
                >
                  {r.video ? (
                    <div className={cardClass}>
                      <video
                        src={r.video}
                        poster={r.poster}
                        autoPlay
                        muted
                        loop
                        playsInline
                        preload="metadata"
                        aria-label={r.title}
                        className="absolute inset-0 size-full object-cover"
                      />
                      <div className="bg-gradient-fade-bottom pointer-events-none absolute inset-0" />
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Watch more on ${r.platform}`}
                        className="absolute right-3 top-3 grid size-9 place-items-center rounded-full bg-navy/60 backdrop-blur"
                      >
                        <Icon className="size-4" />
                      </a>
                      <p className="absolute inset-x-0 bottom-0 p-4 text-sm font-bold">{r.title}</p>
                    </div>
                  ) : (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cardClass}
                    >
                      <img
                        src={r.poster}
                        alt={r.title}
                        loading="lazy"
                        className="absolute inset-0 size-full object-cover transition duration-700 group-hover:scale-105"
                      />
                      <div className="bg-gradient-fade-bottom absolute inset-0" />
                      <span className="absolute right-3 top-3 grid size-9 place-items-center rounded-full bg-navy/60 backdrop-blur">
                        <Icon className="size-4" />
                      </span>
                      <span className="absolute left-1/2 top-1/2 grid size-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-card/90 text-primary shadow-elegant transition group-hover:scale-110">
                        <Play className="ml-1 size-7 fill-current" />
                      </span>
                      <p className="absolute inset-x-0 bottom-0 p-4 text-sm font-bold">{r.title}</p>
                    </a>
                  )}
                </Reveal>
              );
            })}
          </div>
        </div>
      </section>

      {/* Photo grid */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 md:py-24">
        <SectionHeading eyebrow="Project photos" title="Real jobs across South Florida" />
        <div className="no-scrollbar -mx-4 mt-8 flex gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:px-0">
          {CATS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCat(c)}
              className={cn(
                "h-11 whitespace-nowrap rounded-full border px-5 text-sm font-bold transition",
                cat === c
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-foreground hover:border-primary",
              )}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="mt-8 grid auto-rows-[200px] grid-cols-2 gap-3 sm:auto-rows-[240px] md:grid-cols-3 md:gap-4">
          {photos.map((p, i) => (
            <button
              key={p.src + p.alt}
              type="button"
              onClick={() => setLightbox(i)}
              className={cn(
                "group relative overflow-hidden rounded-2xl bg-muted shadow-card",
                p.tall && "row-span-2",
                p.wide && "col-span-2",
              )}
            >
              <img
                src={p.src}
                alt={p.alt}
                loading="lazy"
                className="size-full object-cover transition duration-700 group-hover:scale-105"
              />
              <span className="absolute left-3 top-3 rounded-full bg-card/90 px-3 py-1 text-xs font-bold text-primary">
                {p.cat}
              </span>
            </button>
          ))}
        </div>
      </section>

      {lightbox !== null && photos[lightbox] && (
        <div
          role="dialog"
          aria-label="Photo viewer"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-navy/95 p-4"
          onClick={() => setLightbox(null)}
        >
          <button
            type="button"
            aria-label="Close"
            className="absolute right-4 top-4 grid size-12 place-items-center rounded-full bg-card text-foreground"
          >
            <X />
          </button>
          <figure className="max-w-5xl" onClick={(e) => e.stopPropagation()}>
            <img
              src={photos[lightbox].src}
              alt={photos[lightbox].alt}
              className="max-h-[80vh] w-auto rounded-2xl"
            />
            <figcaption className="mt-3 text-center text-sm text-navy-foreground/80">
              {photos[lightbox].alt}
            </figcaption>
          </figure>
        </div>
      )}

      {/* New construction */}
      <section className="bg-muted/60 py-16 md:py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="New construction" title="Roofs for new builds">
            Builders and homeowners call us while the walls are still going up. Two recent
            new-construction roofs, from underlayment to finished metal.
          </SectionHeading>
          <div className="mt-10 grid gap-8 md:grid-cols-2">
            {[
              {
                before: beforeMetal,
                after: ncFinished,
                beforeAlt:
                  "New-construction home with pink underlayment and the first metal panels going on",
                afterAlt: "Finished brown standing-seam metal roof on the new-construction home",
                caption: "Underlayment and first panels → finished brown standing seam",
              },
              {
                before: beforeShingle,
                after: ncDarkFinished,
                beforeAlt:
                  "New-construction metal roof with panels still going on over underlayment",
                afterAlt: "Finished dark standing-seam metal roof on the new-construction home",
                caption: "Panels going on → finished dark standing seam, two days later",
              },
            ].map((job) => (
              <Reveal key={job.caption}>
                <div className="grid grid-cols-2 gap-3">
                  <figure>
                    <img
                      src={job.before}
                      alt={job.beforeAlt}
                      loading="lazy"
                      className="aspect-[4/3] w-full rounded-2xl object-cover shadow-card"
                    />
                    <figcaption className="mt-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      Going on
                    </figcaption>
                  </figure>
                  <figure>
                    <img
                      src={job.after}
                      alt={job.afterAlt}
                      loading="lazy"
                      className="aspect-[4/3] w-full rounded-2xl object-cover shadow-card"
                    />
                    <figcaption className="mt-2 text-xs font-bold uppercase tracking-wider text-primary">
                      Finished
                    </figcaption>
                  </figure>
                </div>
                <p className="mt-3 text-sm font-semibold text-muted-foreground">{job.caption}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <CtaBand title="Want your roof in our gallery?" />
    </>
  );
}
