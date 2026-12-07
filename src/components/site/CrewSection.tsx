import { Reveal } from "./Reveal";
import { SectionHeading } from "./PageHero";
import { CREW_PHOTOS } from "@/lib/crew";
import { cn } from "@/lib/utils";

/**
 * "Meet the crew" — real Roofer Masters crew photos only.
 * Photos are managed in src/lib/crew.ts (images live in src/assets/crew/).
 */
export function CrewSection() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 md:py-28">
      <SectionHeading eyebrow="Meet the crew" title="The people on your roof">
        No call centers and no strangers — the crew in these photos is the crew that shows up to
        your home. Every shot is from a real Roofer Masters job.
      </SectionHeading>
      <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {CREW_PHOTOS.map((p, i) => (
          <Reveal key={p.src} delay={(i % 3) * 90}>
            <figure
              className={cn(
                "group relative overflow-hidden rounded-3xl shadow-card",
                i === 0 ? "sm:col-span-2 lg:col-span-1" : "",
              )}
            >
              <img
                src={p.src}
                alt={p.alt}
                loading="lazy"
                className="aspect-[4/3] w-full object-cover transition duration-700 group-hover:scale-105"
              />
              <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-fade-bottom p-5 pt-14 text-sm font-bold text-navy-foreground">
                {p.caption}
              </figcaption>
            </figure>
          </Reveal>
        ))}
      </div>
    </section>
  );
}
