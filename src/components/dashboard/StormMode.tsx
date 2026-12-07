import { useEffect, useRef, useState } from "react";
import { Footprints, Mail, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/crm-schema";
import { projectToViewport, satelliteMapTiles, SATELLITE_TILE_PX } from "@/lib/satellite-map";
import {
  orderCanvassingList,
  planBulkCheckIn,
  stormCentroid,
  type StormModePerson,
} from "@/lib/storm-mode";

/**
 * Storm Mode for one storm (built on the 0096 follow-ups): every
 * flagged person for the storm as a map + a canvassing list, plus
 * the one-tap bulk email check-in.
 *
 * The map is the order map's tile approach (src/lib/satellite-map)
 * in read-only form: only people whose property has a measured
 * roof drawing (its geo_reference is the one coordinate the CRM
 * stores) get a pin. Everyone else is still listed — the counts
 * below the map say exactly how many are plotted and why the rest
 * are not. No coordinate is ever invented.
 *
 * The bulk button calls the SMTP-gated server function: with the
 * server email not configured (today's live state) every attempt is
 * recorded as skipped, the follow-ups stay pending, and the result
 * message says nothing was sent.
 */
export function StormMode({
  stormName,
  people,
  busy,
  onBulkEmail,
}: {
  stormName: string;
  people: StormModePerson[];
  busy: boolean;
  onBulkEmail: () => void;
}) {
  const plan = planBulkCheckIn(people);
  const canvassing = orderCanvassingList(people);
  const plotted = people.filter((p) => p.lat !== null && p.lon !== null);
  const centroid = stormCentroid(people);

  return (
    <div className="mt-4 grid gap-4 border border-border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h5 className="font-bold">Storm Mode — {stormName}</h5>
        <span className="text-sm text-muted-foreground">
          {people.length} flagged · {plotted.length} on the map · {plan.emailable.length} pending
          with an email
        </span>
        <Button size="sm" disabled={busy || !plan.emailable.length} onClick={onBulkEmail}>
          <Mail /> Email all pending ({plan.emailable.length})
        </Button>
        {plan.noEmail.length > 0 && (
          <span className="text-xs text-muted-foreground">
            {plan.noEmail.length} pending {plan.noEmail.length === 1 ? "person has" : "people have"}{" "}
            no email on file and won&apos;t be emailed.
          </span>
        )}
      </div>

      {centroid && plotted.length ? (
        <StormMap center={centroid} pins={plotted} />
      ) : (
        <p className="text-sm text-muted-foreground">
          No map pins for this storm yet: none of the flagged properties has a measured roof
          drawing, which is where the CRM stores coordinates. Everyone is still in the canvassing
          list below, ordered by ZIP.
        </p>
      )}
      {plotted.length > 0 && plotted.length < people.length && (
        <p className="text-xs text-muted-foreground">
          {plotted.length} of {people.length} flagged people are on the map — the rest have no
          measured roof drawing on file, so the CRM has no coordinates for them. They are listed
          below regardless.
        </p>
      )}

      <div>
        <h6 className="mb-2 flex items-center gap-2 text-sm font-bold">
          <Footprints className="size-4" /> Canvassing list — door-knocking order
        </h6>
        <p className="mb-2 text-xs text-muted-foreground">
          Nearest first for people with a measured roof drawing (distance from the centre of the
          plotted pins); everyone else follows grouped by ZIP, customers before leads. Value is the
          recorded invoice total where the CRM has one.
        </p>
        <ol className="divide-y divide-border border-y border-border">
          {canvassing.map((person, index) => (
            <li key={person.followupId} className="flex flex-wrap items-center gap-3 py-2">
              <span className="w-6 text-sm font-bold text-muted-foreground">{index + 1}.</span>
              <div className="min-w-0 flex-1">
                <p className="break-words font-semibold">
                  {person.name}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    {person.kind === "customer" ? "Past customer" : "Lead"} · {person.status}
                  </span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {person.address || "No address on file"}
                </p>
              </div>
              {person.valueCents > 0 && <span className="text-sm">{money(person.valueCents)}</span>}
              <span className="text-xs text-muted-foreground">
                {person.distanceMeters !== null
                  ? `${(person.distanceMeters / 1609.34).toFixed(1)} mi away`
                  : `ZIP ${person.zip || "—"} order`}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** Read-only satellite tile map with one pin per plotted person. */
function StormMap({
  center,
  pins,
}: {
  center: { lat: number; lon: number };
  pins: StormModePerson[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 960, height: 320 });
  const zoom = 13;
  const tiles = satelliteMapTiles(center.lat, center.lon, zoom, size.width, size.height);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) setSize({ width: rect.width, height: rect.height });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0)
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label="Map of flagged customers and leads in the storm area"
      className="relative h-80 overflow-hidden bg-muted"
    >
      {tiles.map((tile) => (
        <img
          key={tile.key}
          src={tile.src}
          alt=""
          draggable={false}
          className="pointer-events-none absolute max-w-none"
          style={{
            left: tile.left,
            top: tile.top,
            width: SATELLITE_TILE_PX,
            height: SATELLITE_TILE_PX,
          }}
          onError={(event) => {
            const img = event.currentTarget;
            if (tile.fallbackSrc && img.src !== tile.fallbackSrc) img.src = tile.fallbackSrc;
          }}
        />
      ))}
      {pins.map((person, index) => {
        const offset = projectToViewport({ lat: person.lat!, lon: person.lon! }, center, zoom);
        return (
          <span
            key={person.followupId}
            title={`${person.name} — ${person.address}`}
            className="absolute z-10"
            style={{
              left: size.width / 2 + offset.x,
              top: size.height / 2 + offset.y,
              transform: "translate(-50%, -100%)",
            }}
          >
            <MapPin className="h-7 w-7 fill-red-600 text-white drop-shadow" />
            <span className="pointer-events-none absolute inset-x-0 top-[5px] text-center text-[9px] font-bold leading-none text-white">
              {index + 1}
            </span>
          </span>
        );
      })}
    </div>
  );
}
