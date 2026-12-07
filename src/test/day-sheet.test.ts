import { describe, expect, it } from "vitest";
import {
  buildDaySheet,
  daySheetPrintHtml,
  formatDayLabel,
  googleMapsUrl,
  localDayKey,
  shiftDay,
  storedMaterialLines,
  type DaySheetJobInput,
} from "@/lib/day-sheet";

// CRM improvement #9: the crew day sheet — one page for the day,
// jobs in order, short-form addresses with map links, the stored
// material list for each, and permit/inspection times.

const DAY = "2026-12-07";

function job(overrides: Partial<DaySheetJobInput> = {}): DaySheetJobInput {
  return {
    id: "job-1",
    title: "Metal re-roof",
    status: "scheduled",
    start_date: DAY,
    inspection_at: null,
    permit_status: "approved",
    crew: "",
    notes: "",
    checklist: [],
    material_order: null,
    created_at: "2026-12-05T10:00:00.000Z",
    address: null,
    customerName: null,
    ...overrides,
  };
}

describe("buildDaySheet day selection", () => {
  it("keeps only jobs starting on the chosen day", () => {
    const sheet = buildDaySheet(
      [
        job({ id: "a" }),
        job({ id: "b", start_date: "2026-12-08" }),
        job({ id: "c", start_date: "2026-12-06" }),
      ],
      DAY,
    );
    expect(sheet.totalJobs).toBe(1);
    expect(sheet.groups[0]?.entries.map((e) => e.id)).toEqual(["a"]);
  });

  it("excludes completed jobs and jobs with no start date", () => {
    const sheet = buildDaySheet(
      [
        job({ id: "done", status: "completed" }),
        job({ id: "unscheduled", start_date: null }),
        job({ id: "open", status: "in_progress" }),
      ],
      DAY,
    );
    expect(sheet.totalJobs).toBe(1);
    expect(sheet.groups[0]?.entries[0]?.id).toBe("open");
  });

  it("returns an empty sheet for a day with nothing scheduled", () => {
    const sheet = buildDaySheet([job({ start_date: "2026-12-25" })], DAY);
    expect(sheet.totalJobs).toBe(0);
    expect(sheet.groups).toEqual([]);
  });
});

describe("buildDaySheet entry content", () => {
  it("shows the canonical short-form address, not the raw stored form", () => {
    const sheet = buildDaySheet(
      [job({ address: "18100 SW 139TH CT, MIAMI, FL, 33177" })],
      DAY,
    );
    expect(sheet.groups[0]?.entries[0]?.address).toBe("18100 SW 139th Ct, Miami, FL 33177");
  });

  it("builds the Google Maps link from the raw stored address", () => {
    const raw = "18100 SW 139th Ct, Miami, FL 33177";
    const sheet = buildDaySheet([job({ address: raw })], DAY);
    expect(sheet.groups[0]?.entries[0]?.mapsUrl).toBe(googleMapsUrl(raw));
    expect(googleMapsUrl(raw)).toBe(
      "https://www.google.com/maps/search/?api=1&query=18100%20SW%20139th%20Ct%2C%20Miami%2C%20FL%2033177",
    );
  });

  it("leaves address and map link empty when the job has no property address", () => {
    const entry = buildDaySheet([job({ address: null })], DAY).groups[0]?.entries[0];
    expect(entry?.address).toBeNull();
    expect(entry?.mapsUrl).toBeNull();
  });

  it("reads the stored material-order lines verbatim", () => {
    const lines = [
      { item: "Standing seam panels", qty: 42, unit: "pcs" },
      { item: "Underlayment (1.5 Sq)", qty: 12, unit: "rolls", code: "XFR" },
    ];
    const entry = buildDaySheet([job({ material_order: { lines, source: "report" } })], DAY)
      .groups[0]?.entries[0];
    expect(entry?.materials).toEqual(lines);
  });

  it("treats a missing or malformed material order as no lines", () => {
    expect(storedMaterialLines(null)).toEqual([]);
    expect(storedMaterialLines({})).toEqual([]);
    expect(storedMaterialLines({ lines: "nope" })).toEqual([]);
    expect(storedMaterialLines({ lines: [{ qty: 3 }] })).toEqual([]);
  });

  it("names the permit status in words", () => {
    const entry = buildDaySheet([job({ permit_status: "submitted" })], DAY).groups[0]
      ?.entries[0];
    expect(entry?.permitLabel).toBe("Submitted");
  });

  it("reports the next un-done checklist step with done/total counts", () => {
    const entry = buildDaySheet(
      [
        job({
          checklist: [
            { title: "Tear-off complete", done: true },
            { title: "Dry-in inspection", done: true },
            { title: "Roof installation", done: false },
            { title: "Final inspection", done: false },
          ],
        }),
      ],
      DAY,
    ).groups[0]?.entries[0];
    expect(entry?.nextStep).toBe("Roof installation");
    expect(entry?.checklistDone).toBe(2);
    expect(entry?.checklistTotal).toBe(4);
  });

  it("has no next step when every checklist item is done", () => {
    const entry = buildDaySheet([job({ checklist: [{ title: "Only step", done: true }] })], DAY)
      .groups[0]?.entries[0];
    expect(entry?.nextStep).toBeNull();
    expect(entry?.checklistDone).toBe(1);
  });
});

describe("inspection on the chosen day", () => {
  it("surfaces the inspection time when the inspection falls on the day", () => {
    const at = new Date(2026, 11, 7, 9, 30).toISOString();
    const entry = buildDaySheet([job({ inspection_at: at })], DAY).groups[0]?.entries[0];
    expect(entry?.inspectionTime).toBe("9:30 AM");
  });

  it("hides an inspection scheduled for a different day", () => {
    const at = new Date(2026, 11, 8, 9, 30).toISOString();
    const entry = buildDaySheet([job({ inspection_at: at })], DAY).groups[0]?.entries[0];
    expect(entry?.inspectionTime).toBeNull();
  });

  it("hides a missing or unparseable inspection time", () => {
    expect(buildDaySheet([job({ inspection_at: null })], DAY).groups[0]?.entries[0]
      ?.inspectionTime).toBeNull();
    expect(buildDaySheet([job({ inspection_at: "not a date" })], DAY).groups[0]?.entries[0]
      ?.inspectionTime).toBeNull();
  });
});

describe("crew grouping and ordering", () => {
  it("groups by crew label, named crews alphabetical, unlabeled last", () => {
    const sheet = buildDaySheet(
      [
        job({ id: "z1", crew: "Zulu crew" }),
        job({ id: "none", crew: "" }),
        job({ id: "a1", crew: "Alpha crew" }),
        job({ id: "blank", crew: "   " }),
      ],
      DAY,
    );
    expect(sheet.groups.map((g) => g.crew)).toEqual(["Alpha crew", "Zulu crew", null]);
    expect(sheet.groups[2]?.entries.map((e) => e.id)).toEqual(["none", "blank"]);
  });

  it("orders jobs inside a group by created_at, then title", () => {
    const sheet = buildDaySheet(
      [
        job({ id: "late", created_at: "2026-12-05T12:00:00.000Z", title: "Bravo" }),
        job({ id: "early-b", created_at: "2026-12-05T08:00:00.000Z", title: "Bravo" }),
        job({ id: "early-a", created_at: "2026-12-05T08:00:00.000Z", title: "Alpha" }),
      ],
      DAY,
    );
    expect(sheet.groups[0]?.entries.map((e) => e.id)).toEqual(["early-a", "early-b", "late"]);
  });

  it("produces a single unlabeled group when no job names a crew", () => {
    const sheet = buildDaySheet([job({ id: "a" }), job({ id: "b" })], DAY);
    expect(sheet.groups).toHaveLength(1);
    expect(sheet.groups[0]?.crew).toBeNull();
  });
});

describe("day helpers", () => {
  it("formats and shifts day keys in local time", () => {
    expect(localDayKey(new Date(2026, 11, 7, 23, 59))).toBe("2026-12-07");
    expect(shiftDay("2026-12-07", 1)).toBe("2026-12-08");
    expect(shiftDay("2026-12-07", -1)).toBe("2026-12-06");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(formatDayLabel("2026-12-07")).toBe("Monday, December 7, 2026");
  });
});

describe("daySheetPrintHtml", () => {
  it("prints the day, jobs, addresses, and materials", () => {
    const sheet = buildDaySheet(
      [
        job({
          title: "Metal re-roof",
          customerName: "Maria Piega",
          address: "18100 SW 139TH CT, MIAMI, FL, 33177",
          material_order: { lines: [{ item: "Panels", qty: 10, unit: "pcs" }] },
        }),
      ],
      DAY,
    );
    const html = daySheetPrintHtml(sheet);
    expect(html).toContain("Monday, December 7, 2026");
    expect(html).toContain("Metal re-roof");
    expect(html).toContain("Maria Piega");
    expect(html).toContain("18100 SW 139th Ct, Miami, FL 33177");
    expect(html).toContain("Panels — 10 pcs");
    // A single unlabeled group prints no crew header.
    expect(html).not.toContain("No crew assigned");
  });

  it("prints crew headers when the day splits across crews", () => {
    const sheet = buildDaySheet(
      [job({ id: "a", crew: "Alpha crew" }), job({ id: "b", crew: "" })],
      DAY,
    );
    const html = daySheetPrintHtml(sheet);
    expect(html).toContain("Alpha crew");
    expect(html).toContain("No crew assigned");
  });

  it("escapes stored values before printing", () => {
    const sheet = buildDaySheet(
      [job({ title: `Roof <script>alert("x")</script> & 'tile'` })],
      DAY,
    );
    const html = daySheetPrintHtml(sheet);
    expect(html).not.toContain(`<script>alert("x")</script>`);
    expect(html).toContain("Roof &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;tile&#39;");
  });

  it("prints an honest empty-day message", () => {
    const html = daySheetPrintHtml(buildDaySheet([], DAY));
    expect(html).toContain("No jobs scheduled for this day.");
  });
});
