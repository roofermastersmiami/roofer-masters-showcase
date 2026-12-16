import { z } from "zod";
import { ROOF_TYPES } from "./instant-estimate-schema";

export type ProposalSystem = (typeof ROOF_TYPES)[number];

/**
 * Per-system proposal templates (Fredy, 2026-12-04).
 *
 * A template is structured data — never a text blob: ordered sections,
 * each with a title, body text and line items. A line item REFERENCES a
 * roof_cost_catalog row by id and carries a quantity rule, so quantities
 * and prices always come from the live catalog and the owner's edits to
 * a material or a price flow into the next proposal automatically.
 *
 * The fill contract (fillProposalFromTemplate) is the single code path
 * that turns a template + a roof measurement into a complete proposal
 * draft: the Proposals UI's "New proposal from template" uses it today,
 * and the auto-finish automation will call the same function when a
 * measurement completes — no hand-assembly either way.
 *
 * Assembly chaining (migration 0088): a template may name ONE roof
 * assembly (proposal_templates.assembly_id, src/lib/roof-assemblies.ts).
 * When the caller passes the resolved assembly to the fill, the
 * assembly's bill of materials becomes the proposal's materials section
 * — priced live from the catalog with the same quantity rules — and the
 * template's own sections supply scope wording and terms around the
 * inherited stack. Editing the assembly then updates every template
 * that references it, so the permit's stack and the proposal's stack
 * are the same list, not two copies that can drift. A linked template's
 * own material lines are NOT priced (never both stacks); the fill
 * reports how many were superseded in its warnings instead of dropping
 * them silently.
 *
 * Warranty and credential language in the seeds is NEUTRAL EDITABLE
 * PLACEHOLDER text only. Roofer Masters does not hold a Florida roofing
 * contractor license yet, so no seed may claim one, and no warranty
 * terms are invented — the owner edits the placeholders in the UI.
 */

export const QTY_KINDS = ["per_square", "per_lf", "per_facet", "per_pipe", "fixed"] as const;
export type QtyKind = (typeof QTY_KINDS)[number];

export const EDGE_KINDS = [
  "eave",
  "rake",
  "ridge",
  "hip",
  "valley",
  "ridge_hip",
  "perimeter",
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export const QTY_KIND_LABELS: Record<QtyKind, string> = {
  per_square: "Per square",
  per_lf: "Per linear foot",
  per_facet: "Per roof section",
  per_pipe: "Per pipe / vent",
  fixed: "Fixed quantity",
};

export const EDGE_LABELS: Record<EdgeKind, string> = {
  eave: "Eaves",
  rake: "Rakes",
  ridge: "Ridge",
  hip: "Hips",
  valley: "Valleys",
  ridge_hip: "Ridge + hips",
  perimeter: "Perimeter (eaves + rakes)",
};

export const proposalTemplateItemSchema = z.object({
  id: z.string().min(1).max(80),
  catalog_id: z.string().uuid().nullable(),
  qty_kind: z.enum(QTY_KINDS),
  qty_factor: z.number().finite().min(0).max(100000),
  edge: z.enum(EDGE_KINDS).nullable(),
  waste: z.boolean(),
  note: z.string().max(300),
  /** Alternative-assembly line (e.g. the VersaShield + felt stack next to
   *  the XFR line): carried in the template with its quantity rule, but
   *  NOT priced into a filled proposal — an assembly choice is one or
   *  the other, never both. The fill returns these under `alternatives`
   *  so a caller can show what the other assembly would take. Absent =
   *  a regular priced line (all pre-existing stored content). */
  optional: z.boolean().optional(),
});
export type ProposalTemplateItem = z.infer<typeof proposalTemplateItemSchema>;

export const proposalTemplateSectionSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(160),
  body: z.string().max(8000),
  items: z.array(proposalTemplateItemSchema).max(60),
});
export type ProposalTemplateSection = z.infer<typeof proposalTemplateSectionSchema>;

export const proposalTemplateContentSchema = z.object({
  name: z.string().trim().min(1).max(160),
  waste_pct: z.number().finite().min(0).max(50),
  terms: z.string().max(20000),
  sections: z.array(proposalTemplateSectionSchema).min(1).max(30),
});
export type ProposalTemplateContent = z.infer<typeof proposalTemplateContentSchema>;

/** A catalog row as the fill contract needs it (subset of roof_cost_catalog). */
export type ProposalCatalogEntry = {
  id: string;
  system: string;
  item: string;
  unit: string;
  unit_cents: number;
};

/** A roof measurement in the same shape the takeoff engine already uses
 *  (material-order.ts RoofReport / service edge totals). */
export type ProposalMeasurement = {
  area_sqft: number;
  /** Dominant pitch, rise per 12. Informational — printed in the scope. */
  pitch?: number | undefined;
  facet_count?: number | undefined;
  pipes?: number | undefined;
  edges: {
    eave_lf: number;
    rake_lf: number;
    ridge_lf: number;
    hip_lf: number;
    valley_lf: number;
  };
  /** Detachable structures the measurement split off the main house
   *  (Fredy's scope rule, 2026-12-07): patio covers, sheds, additions
   *  and separate buildings are NEVER merged into the main-house total
   *  and never silently dropped — the fill emits each one as its own
   *  proposal section with its own subtotal, priced separately, so the
   *  roofer may include it deliberately. `area_sqft` above is the
   *  MAIN HOUSE only whenever this list is present. */
  detachable_sections?: readonly { label: string; area_sqft: number }[] | undefined;
};

export type FilledLine = {
  catalog_id: string;
  item: string;
  unit: string;
  qty: number;
  unit_cents: number;
  line_cents: number;
  note: string;
};

export type FilledSection = {
  id: string;
  title: string;
  body: string;
  lines: FilledLine[];
  /** True when this section is a detachable structure priced
   *  separately (Fredy's scope rule): its subtotal is NOT part of
   *  materials_cents, the suggested total or the proposal amount. */
  detachable?: boolean;
  /** The detachable section's own subtotal (rate-range midpoint for
   *  its squares), or null when no installed rate exists to price it
   *  with — the roofer sets that price before sending. */
  subtotal_cents?: number | null;
};

export type FilledProposal = {
  system: ProposalSystem;
  waste_pct: number;
  squares: number;
  /** The roof assembly the materials stack came from, when the template
   *  is linked to one (migration 0088); null = the template's own line
   *  items are the stack. */
  assembly: { name: string } | null;
  sections: FilledSection[];
  /** Sum of the priced catalog line items (materials build-up). */
  materials_cents: number;
  /** squares × the system's enabled installed-rate range, when a rate exists. */
  rate_range_cents: { low: number; high: number } | null;
  /** Draft proposal total: the rate-range midpoint when a rate exists,
   *  otherwise the materials build-up. Always owner-editable downstream. */
  suggested_total_cents: number;
  rate_check: {
    /** True when the materials build-up alone exceeds the installed high
     *  end — a pricing inconsistency the owner should see, never hidden. */
    materials_exceed_installed_high: boolean | null;
    materials_share_of_installed_high_pct: number | null;
    warnings: string[];
  };
  /** Template items whose catalog row no longer exists (deleted material). */
  missing_items: string[];
  /** Detachable structures priced separately, each with its own
   *  subtotal — never included in materials_cents, the suggested
   *  total or amount_cents (Fredy's scope rule). */
  detachable_sections: {
    label: string;
    area_sqft: number;
    squares: number;
    subtotal_cents: number | null;
  }[];
  /** Sum of the detachable subtotals, or null when any one of them
   *  could not be priced (no installed rate). */
  detachable_total_cents: number | null;
  /** Alternative-assembly lines (item.optional): quantities computed the
   *  same way, but excluded from materials_cents, the priced sections and
   *  the customer scope — the other assembly choice, shown for reference. */
  alternatives: FilledLine[];
  /** Customer-facing scope text (quantities shown, unit costs never shown —
   *  the repo rule for customer proposal projections). */
  scope_text: string;
  terms_text: string;
  amount_cents: number;
};

const roundMoney = (n: number) => Math.round(n);

/** Quantity for one template item against a measurement. Waste applies
 *  only to items flagged for it (covering materials), never to fixed
 *  counts like pipe boots. Countable units round up to whole units;
 *  materials sold by the square keep two decimals. */
/**
 * Bracketed placeholders the template seeds leave for the roofer to
 * fill ("[deposit amount or percentage — edit]"). Every seed form
 * carries the word "edit" inside the brackets, so that is the marker:
 * if any survive into a filled proposal, the homeowner would read the
 * instruction itself. Returns the distinct placeholders found.
 */
export function findUnresolvedPlaceholders(text: string): string[] {
  const found = text.match(/\[[^\]]*\bedit\b[^\]]*\]/gi) ?? [];
  return [...new Set(found)];
}

export function templateItemQuantity(
  item: ProposalTemplateItem,
  measurement: ProposalMeasurement,
  squares: number,
  wastePct: number,
  unit: string,
): number {
  const edges = measurement.edges;
  const edgeLf: Record<EdgeKind, number> = {
    eave: edges.eave_lf,
    rake: edges.rake_lf,
    ridge: edges.ridge_lf,
    hip: edges.hip_lf,
    valley: edges.valley_lf,
    ridge_hip: edges.ridge_lf + edges.hip_lf,
    perimeter: edges.eave_lf + edges.rake_lf,
  };
  let base: number;
  switch (item.qty_kind) {
    case "per_square":
      base = squares * item.qty_factor;
      break;
    case "per_lf":
      base = (item.edge ? edgeLf[item.edge] : 0) * item.qty_factor;
      break;
    case "per_facet":
      base = (measurement.facet_count ?? 1) * item.qty_factor;
      break;
    case "per_pipe":
      base = (measurement.pipes ?? 0) * item.qty_factor;
      break;
    case "fixed":
      base = item.qty_factor;
      break;
  }
  const withWaste = item.waste ? base * (1 + wastePct / 100) : base;
  if (unit === "square") return Math.round(withWaste * 100) / 100;
  return Math.max(0, Math.ceil(withWaste - 1e-9));
}

const fmtQty = (qty: number) =>
  Number.isInteger(qty) ? String(qty) : qty.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * THE FILL CONTRACT. Given a system's template, the live catalog and a
 * measurement, produce the complete proposal draft. Pure and unit-tested;
 * the UI preview, the UI's create-from-template action and the future
 * auto-finish hook all call this one function.
 */
export function fillProposalFromTemplate(input: {
  system: ProposalSystem;
  template: ProposalTemplateContent;
  catalog: readonly ProposalCatalogEntry[];
  measurement: ProposalMeasurement;
  /** The system's installed rate range in cents per square, when enabled. */
  rate?: { low_cents: number; high_cents: number } | null;
  /** The template's linked roof assembly (migration 0088), resolved by
   *  the caller from the company's own assemblies. Its items use the
   *  exact item shape above (roof-assemblies.ts shares the vocabulary),
   *  so they feed the same quantity/pricing path unchanged. When given,
   *  the assembly's items are the proposal's materials section and the
   *  template's own material lines are not priced. */
  assembly?: { name: string; items: readonly ProposalTemplateItem[] } | null;
}): FilledProposal {
  const { system, template, catalog, measurement } = input;
  const rate = input.rate ?? null;
  const assembly = input.assembly ?? null;
  const squares = measurement.area_sqft / 100;
  const byId = new Map(catalog.map((row) => [row.id, row]));
  const missing: string[] = [];
  const alternatives: FilledLine[] = [];
  /** Resolve one item list into priced lines, honouring the alternative
   *  (optional) split and the missing-catalog reporting — the one path
   *  both template sections and the inherited assembly stack flow through. */
  const resolveLines = (items: readonly ProposalTemplateItem[]): FilledLine[] => {
    const lines: FilledLine[] = [];
    for (const item of items) {
      const entry = item.catalog_id ? byId.get(item.catalog_id) : undefined;
      if (!entry) {
        missing.push(item.id);
        continue;
      }
      const qty = templateItemQuantity(item, measurement, squares, template.waste_pct, entry.unit);
      if (qty <= 0) continue; // e.g. valley metal on a roof with no valleys
      const line: FilledLine = {
        catalog_id: entry.id,
        item: entry.item,
        unit: entry.unit,
        qty,
        unit_cents: entry.unit_cents,
        line_cents: roundMoney(qty * entry.unit_cents),
        note: item.note,
      };
      // Alternative-assembly lines are quantified for reference but never
      // priced in alongside the standard assembly (one or the other).
      if (item.optional) alternatives.push(line);
      else lines.push(line);
    }
    return lines;
  };
  const templateSections: FilledSection[] = template.sections.map((section) => ({
    id: section.id,
    title: section.title,
    body: section.body,
    // A linked template's own material lines are superseded by the
    // assembly's stack — counted for the warning below, never priced.
    lines: assembly ? [] : resolveLines(section.items),
  }));
  let sections = templateSections;
  let supersededLines = 0;
  if (assembly) {
    supersededLines = template.sections.reduce(
      (count, section) => count + section.items.filter((item) => !item.optional).length,
      0,
    );
    const assemblySection: FilledSection = {
      id: "assembly-materials",
      title: `Materials — ${assembly.name}`,
      body: `The material stack for this roof comes from the ${assembly.name} roof assembly — the same stack named on the permit — measured and priced for this roof below.`,
      lines: resolveLines(assembly.items),
    };
    // The stack takes the place of the template's first material-bearing
    // section, so the scope reads tear-off → materials → the remaining
    // scope sections in the template's own order.
    const insertAt = template.sections.findIndex((section) => section.items.length > 0);
    sections =
      insertAt === -1
        ? [...templateSections, assemblySection]
        : [
            ...templateSections.slice(0, insertAt),
            assemblySection,
            ...templateSections.slice(insertAt),
          ];
  }
  // Detachable structures (Fredy's scope rule, 2026-12-07): each one
  // becomes its own section with its own subtotal, priced off the same
  // installed rate range at its midpoint — the payload carries areas
  // for these sections, not the edge detail a materials build-up
  // needs, so no catalog lines are invented for them. Their subtotals
  // stay OUT of materials_cents, the rate range and the suggested
  // total: the proposal total is the main house only, and the roofer
  // adds a detachable structure deliberately if they take it on.
  const detachableInput = (measurement.detachable_sections ?? []).filter(
    (section) => section.label.trim() && section.area_sqft > 0,
  );
  const detachable_sections = detachableInput.map((section) => {
    const sectionSquares = section.area_sqft / 100;
    return {
      label: section.label.trim(),
      area_sqft: section.area_sqft,
      squares: sectionSquares,
      subtotal_cents: rate
        ? roundMoney((sectionSquares * ((rate.low_cents + rate.high_cents) / 2)) / 100) * 100
        : null,
    };
  });
  const detachable_total_cents = detachable_sections.length
    ? detachable_sections.every((section) => section.subtotal_cents !== null)
      ? detachable_sections.reduce((sum, section) => sum + (section.subtotal_cents ?? 0), 0)
      : null
    : null;
  const detachableFilledSections: FilledSection[] = detachable_sections.map((section, index) => ({
    id: `detachable-${index + 1}`,
    title: `${section.label} — detachable structure`,
    body:
      `Measured separately from the main house: ${section.area_sqft.toLocaleString("en-US")} sq ft (${fmtQty(Math.round(section.squares * 100) / 100)} squares). ` +
      `This structure is priced separately and is NOT included in the proposal total for the main house — it is included only if you choose to take it on.`,
    lines: [],
    detachable: true,
    subtotal_cents: section.subtotal_cents,
  }));
  sections = [...sections, ...detachableFilledSections];
  const materials_cents = sections.reduce(
    (sum, section) => sum + section.lines.reduce((s, line) => s + line.line_cents, 0),
    0,
  );
  const rate_range_cents = rate
    ? {
        low: roundMoney(squares * rate.low_cents),
        high: roundMoney(squares * rate.high_cents),
      }
    : null;
  const suggested_total_cents = rate_range_cents
    ? roundMoney((rate_range_cents.low + rate_range_cents.high) / 2 / 100) * 100
    : materials_cents;
  const warnings: string[] = [];
  let materials_exceed: boolean | null = null;
  let share: number | null = null;
  if (rate_range_cents) {
    materials_exceed = materials_cents > rate_range_cents.high;
    share =
      rate_range_cents.high > 0
        ? Math.round((materials_cents / rate_range_cents.high) * 1000) / 10
        : null;
    if (materials_exceed)
      warnings.push(
        "The priced materials build-up is higher than the top of this system's installed rate range — check the catalog prices or the rate range before sending.",
      );
  } else {
    warnings.push(
      "No enabled installed rate for this roof system, so the draft total is the materials build-up only — set the total before sending.",
    );
  }
  if (missing.length)
    warnings.push(
      `${missing.length} template item${missing.length === 1 ? "" : "s"} point${missing.length === 1 ? "s" : ""} at a catalog material that no longer exists and were skipped — fix the template.`,
    );
  if (assembly && supersededLines > 0)
    warnings.push(
      `This template is linked to the "${assembly.name}" assembly, so the proposal's materials come from the assembly — ${supersededLines} material line${supersededLines === 1 ? "" : "s"} in the template's own sections were not priced. Edit the assembly to change the stack.`,
    );
  if (detachable_sections.length)
    warnings.push(
      detachable_total_cents !== null
        ? `This measurement split off ${detachable_sections.length} detachable structure${detachable_sections.length === 1 ? "" : "s"} (${detachable_sections.map((s) => s.label).join(", ")}). Each is its own section below with its own subtotal, priced separately — none of it is in the proposal total, which is the main house only.`
        : `This measurement split off ${detachable_sections.length} detachable structure${detachable_sections.length === 1 ? "" : "s"} (${detachable_sections.map((s) => s.label).join(", ")}). Each is its own section below, priced separately, and none of it is in the proposal total — set each structure's price before sending if you include it.`,
    );

  const scopeLines: string[] = [];
  const facts: string[] = [
    `Roof measurement: ${measurement.area_sqft.toLocaleString("en-US")} sq ft (${fmtQty(Math.round(squares * 100) / 100)} squares)`,
  ];
  if (measurement.pitch) facts.push(`dominant pitch ${measurement.pitch}/12`);
  if (measurement.facet_count)
    facts.push(
      `${measurement.facet_count} roof section${measurement.facet_count === 1 ? "" : "s"}`,
    );
  if (detachable_sections.length)
    facts.push(
      `main house only — ${detachable_sections.length} detachable structure${detachable_sections.length === 1 ? "" : "s"} measured separately below`,
    );
  scopeLines.push(`${facts.join(", ")}.`, "");
  sections.forEach((section, index) => {
    scopeLines.push(`${index + 1}. ${section.title}`);
    if (section.body.trim()) scopeLines.push(section.body.trim());
    if (section.lines.length) {
      scopeLines.push("Materials:");
      for (const line of section.lines)
        scopeLines.push(`- ${line.item} — ${fmtQty(line.qty)} ${line.unit}`);
    }
    scopeLines.push("");
  });

  return {
    system,
    waste_pct: template.waste_pct,
    squares,
    assembly: assembly ? { name: assembly.name } : null,
    sections,
    materials_cents,
    rate_range_cents,
    suggested_total_cents,
    rate_check: {
      materials_exceed_installed_high: materials_exceed,
      materials_share_of_installed_high_pct: share,
      warnings,
    },
    missing_items: missing,
    detachable_sections,
    detachable_total_cents,
    alternatives,
    scope_text: scopeLines.join("\n").trim(),
    terms_text: template.terms,
    amount_cents: suggested_total_cents,
  };
}

// ---------------------------------------------------------------------------
// Starter seed content. Items reference catalog materials BY NAME (the
// names seeded by migration 0071 from pricing-templates.ts MATERIAL_SEEDS);
// resolveSeedTemplate turns names into live catalog ids. Migration 0074
// seeds the same content into the database for every existing company.
// ---------------------------------------------------------------------------

export type ProposalTemplateSeedItem = {
  /** Catalog item name within the same system. */
  item: string;
  qty_kind: QtyKind;
  qty_factor: number;
  edge?: EdgeKind;
  waste: boolean;
  note?: string;
  /** Alternative-assembly line — quantified for reference, never priced
   *  into a proposal alongside the standard assembly. */
  optional?: boolean;
};
export type ProposalTemplateSeedSection = {
  id: string;
  title: string;
  body: string;
  items: ProposalTemplateSeedItem[];
};
export type ProposalTemplateSeed = {
  system: ProposalSystem;
  name: string;
  waste_pct: number;
  terms: string;
  sections: ProposalTemplateSeedSection[];
};

const SHARED_TERMS = `Payment schedule
- Deposit: [deposit amount or percentage — edit] due when this proposal is signed.
- Progress payment: [progress payment — edit] due when materials are delivered and work begins.
- Balance due at substantial completion, after the final walkthrough.

Warranty
- [Workmanship warranty — edit: describe the workmanship warranty you offer.]
- [Manufacturer warranty — edit: describe the manufacturer warranty for the installed system.]

Exclusions & notes
- [Exclusions — edit: anything not included, such as structural repairs beyond the decking allowance, gutters, painting or electrical work.]
- This proposal is valid for [number of days — edit] days.
- Any change order is priced and approved in writing before the extra work starts.`;

// Company-neutral by design (white-label sweep, Dec 14 2026): these
// code seeds are what a NEW company receives, so the shared bodies
// speak in first person and never name the platform operator —
// each company edits its own template copies afterwards.
const CLOSEOUT_BODY =
  "We obtain the building permit and schedule every required inspection. The site is kept clean daily, all debris is hauled away, a magnetic nail sweep is done at completion, and the job ends with a final walkthrough with the homeowner.";

const TEAR_OFF_BODY =
  "Remove the existing roof covering down to the wood deck and haul away all debris. Inspect the full deck and replace water-damaged or delaminated decking at [decking unit price — edit] per sheet, documented with photos before anything is covered. Re-nail the deck to the current Florida Building Code fastening schedule where required.";

export const PROPOSAL_TEMPLATE_SEEDS: ProposalTemplateSeed[] = [
  {
    system: "Metal Roof",
    name: "Metal Roof — standard replacement",
    waste_pct: 10,
    terms: SHARED_TERMS,
    sections: [
      { id: "tear-off", title: "Removal & deck preparation", body: TEAR_OFF_BODY, items: [] },
      {
        id: "underlayment",
        title: "Underlayment",
        body: "Install a self-adhered, metal-approved underlayment over the full deck as the secondary water barrier, lapped and sealed to the manufacturer's specification for metal roofing in the High-Velocity Hurricane Zone.",
        items: [
          {
            item: "Polystick XFR Underlayment (1.5 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.6667,
            waste: true,
            note: "About 1.5 squares net per roll (1.6 gross) — order by net",
          },
          {
            item: "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.5,
            waste: true,
            optional: true,
            note: "Alternative assembly (with VersaShield below) — price INSTEAD of the Polystick XFR underlayment above, not in addition to it",
          },
          {
            item: "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.3158,
            waste: true,
            optional: true,
            note: "About 3.17 squares net per roll after the 4-in NOA laps (3.5 gross) — order by net. Alternative assembly with the #30 felt above — price instead of the Polystick XFR underlayment, not in addition to it",
          },
        ],
      },
      {
        id: "covering",
        title: "Standing-seam metal roof",
        body: "Install new standing-seam metal panels, [panel profile, gauge and color — edit], mechanically seamed and fastened with the manufacturer's approved clip system so the panels can move with temperature. Panels are cut to the measured length of each roof plane.",
        items: [
          {
            item: "Standing seam metal panels",
            qty_kind: "per_square",
            qty_factor: 1,
            waste: true,
          },
          {
            item: "Manufacturer-approved panel fasteners",
            qty_kind: "per_square",
            qty_factor: 0.1,
            waste: false,
            note: "Clips and screws, about 1 box per 10 squares",
          },
        ],
      },
      {
        id: "flashing",
        title: "Trim, flashing & penetrations",
        body: "Fabricate and install perimeter and transition trim, drip edge and valley metal in matching finish. Flash every penetration and seal all joints with polyurethane roof sealant.",
        items: [
          {
            item: "Metal roof perimeter and transition trim",
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "perimeter",
            waste: false,
            note: "10-ft sticks",
          },
          {
            item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "perimeter",
            waste: false,
          },
          {
            item: '16" W-Valley Metal Flashing (10ft)',
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "valley",
            waste: false,
          },
          {
            item: "Lead / Bullet Pipe Flashing Boots",
            qty_kind: "per_pipe",
            qty_factor: 1,
            waste: false,
          },
          {
            item: "Polyurethane Roof Sealant Tubes",
            qty_kind: "per_square",
            qty_factor: 0.25,
            waste: false,
          },
        ],
      },
      { id: "closeout", title: "Permit, inspections & cleanup", body: CLOSEOUT_BODY, items: [] },
    ],
  },
  {
    system: "Shingle Roof",
    name: "Shingle Roof — standard replacement",
    waste_pct: 10,
    terms: SHARED_TERMS,
    sections: [
      { id: "tear-off", title: "Removal & deck preparation", body: TEAR_OFF_BODY, items: [] },
      {
        id: "underlayment",
        title: "Underlayment",
        body: "Install a self-adhered peel & stick underlayment over the full deck as the secondary water barrier (ice & water shield), fastened with tin caps and ring-shank nails to the High-Velocity Hurricane Zone schedule.",
        items: [
          {
            item: "Self-Adhered Peel & Stick Underlayment (2 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.5464,
            waste: true,
            note: "About 1.83 squares net per roll (2 gross) — order by net",
          },
          {
            item: '1-5/8" Tin Caps + Ring Shank Nails',
            qty_kind: "per_square",
            qty_factor: 0.1,
            waste: false,
          },
          {
            item: "Polystick IR-Xe Ice & Water Shield (2 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.5556,
            waste: true,
            optional: true,
            note: "Branded peel-and-stick — the named-product alternative to the generic peel-and-stick line above; use one or the other. About 1.8 squares net per roll (Polyglass PDS)",
          },
          {
            item: "Synthetic Underlayment — GAF FeltBuster (10 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.1066,
            waste: true,
            optional: true,
            note: "Mechanically fastened field option for decks not specified full peel-and-stick. About 9.38 squares net per roll (10 gross) — order by net",
          },
        ],
      },
      {
        id: "covering",
        title: "Architectural shingle roof",
        body: "Install architectural laminate shingles, [shingle line and color — edit], HVHZ rated, with starter strip at every eave and rake. Shingles are fastened with galvanized ring-shank coil nails to the manufacturer's high-wind schedule.",
        items: [
          {
            item: "Architectural Shingles (HVHZ Rated)",
            qty_kind: "per_square",
            qty_factor: 3,
            waste: true,
            note: "3 bundles per square",
          },
          {
            item: "Starter Strip Shingles",
            qty_kind: "per_lf",
            qty_factor: 0.01,
            edge: "perimeter",
            waste: false,
            note: "About 100 linear ft per bundle",
          },
          {
            item: '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)',
            qty_kind: "per_square",
            qty_factor: 0.0625,
            waste: false,
            note: "About 1 box per 16 squares",
          },
        ],
      },
      {
        id: "ridge",
        title: "Ridge cap & ventilation",
        body: "Install hip & ridge cap shingles to match the field shingle, and shingle-over ridge vent along the main ridge for attic ventilation.",
        items: [
          {
            item: "Hip & Ridge Cap Shingles",
            qty_kind: "per_lf",
            qty_factor: 0.0303,
            edge: "ridge_hip",
            waste: false,
            note: "About 33 linear ft per bundle",
          },
          {
            item: "Ridge vent (4 ft)",
            qty_kind: "per_lf",
            qty_factor: 0.25,
            edge: "ridge",
            waste: false,
            note: "4-ft sections",
          },
        ],
      },
      {
        id: "flashing",
        title: "Flashing & penetrations",
        body: "Install new drip edge at eaves and rakes and W-valley metal in every valley. Flash every plumbing vent and penetration and seal all joints with polyurethane roof sealant.",
        items: [
          {
            item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "perimeter",
            waste: false,
          },
          {
            item: '16" W-Valley Metal Flashing (10ft)',
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "valley",
            waste: false,
          },
          {
            item: "Lead / Bullet Pipe Flashing Boots",
            qty_kind: "per_pipe",
            qty_factor: 1,
            waste: false,
          },
          {
            item: "Polyurethane Roof Sealant Tubes",
            qty_kind: "per_square",
            qty_factor: 0.1,
            waste: false,
          },
        ],
      },
      { id: "closeout", title: "Permit, inspections & cleanup", body: CLOSEOUT_BODY, items: [] },
    ],
  },
  {
    system: "Tile Roof",
    name: "Tile Roof — standard replacement",
    waste_pct: 10,
    terms: SHARED_TERMS,
    sections: [
      { id: "tear-off", title: "Removal & deck preparation", body: TEAR_OFF_BODY, items: [] },
      {
        id: "underlayment",
        title: "Underlayment system",
        body: "Mechanically fasten an ASTM #30 anchor base sheet, then install an HVHZ tile cap sheet over the full deck as the secondary water barrier — the layer that actually keeps a tile roof dry.",
        items: [
          {
            item: "ASTM #30 / Anchor Base Sheet (2 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.5,
            waste: true,
          },
          {
            item: "HVHZ Tile Cap Sheet Underlayment (1 Sq)",
            qty_kind: "per_square",
            qty_factor: 1.0204,
            waste: true,
            note: "About 0.98 square net per roll — order by net",
          },
          {
            item: "Polystick TU Plus Tile Underlayment (2 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.5,
            waste: true,
            optional: true,
            note: "Single-ply alternative to the base sheet + cap sheet pair above — use instead of them, not in addition. About 2 squares net per roll (Polyglass PDS)",
          },
        ],
      },
      {
        id: "covering",
        title: "Concrete tile roof",
        body: "Install concrete field tiles, [tile profile and color — edit], over battens where the chosen system requires them [batten detail — edit]. Tiles are set with 2-component polyurethane tile adhesive, with mortar at hips and ridges, to the manufacturer's HVHZ attachment schedule.",
        items: [
          {
            item: "Concrete Roof Field Tiles",
            qty_kind: "per_square",
            qty_factor: 92,
            waste: true,
            note: "About 92 pieces per square",
          },
          {
            item: "2-Component Polyurethane Tile Adhesive Kit",
            qty_kind: "per_square",
            qty_factor: 0.2857,
            waste: false,
            note: "About 1 kit per 3.5 squares",
          },
          {
            item: "Color-Matched Roof Tile Mortar (50lb)",
            qty_kind: "per_lf",
            qty_factor: 0.05,
            edge: "ridge_hip",
            waste: false,
            note: "About 1 bag per 20 linear ft",
          },
        ],
      },
      {
        id: "flashing",
        title: "Trim, flashing & eave closure",
        body: "Install barrel / rake ridge tiles at hips and ridges, bird stop at the eaves, tile drip edge and W-valley metal. Flash every penetration and seal all joints with polyurethane roof sealant.",
        items: [
          {
            item: "Barrel / Rake Ridge Tiles",
            qty_kind: "per_lf",
            qty_factor: 1,
            edge: "ridge_hip",
            waste: true,
            note: "About 1 piece per linear ft",
          },
          {
            item: "Bird stop / eave closure (10 ft)",
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "eave",
            waste: false,
          },
          {
            item: "26ga Galvalume Tile Drip Edge (10ft)",
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "perimeter",
            waste: false,
          },
          {
            item: '16" W-Valley Metal Flashing (10ft)',
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "valley",
            waste: false,
          },
          {
            item: "Lead / Bullet Pipe Flashing Boots",
            qty_kind: "per_pipe",
            qty_factor: 1,
            waste: false,
          },
          {
            item: "Polyurethane Roof Sealant Tubes",
            qty_kind: "per_square",
            qty_factor: 0.1,
            waste: false,
          },
        ],
      },
      { id: "closeout", title: "Permit, inspections & cleanup", body: CLOSEOUT_BODY, items: [] },
    ],
  },
  {
    system: "TPO",
    name: "TPO — standard replacement",
    waste_pct: 10,
    terms: SHARED_TERMS,
    sections: [
      {
        id: "preparation",
        title: "Roof preparation",
        body: "[Tear-off or recover — edit: state whether the existing roof is removed to the deck or the new system is installed over a prepared existing roof.] Inspect the deck or existing surface, repair soft or damaged areas at [unit price — edit], and confirm positive drainage to the existing drains and scuppers before the new system is installed.",
        items: [],
      },
      {
        id: "insulation",
        title: "Insulation",
        body: "Install polyiso insulation board over the full roof, mechanically fastened with plates and fasteners to the manufacturer's wind-uplift schedule.",
        items: [
          {
            item: "Insulation board (4x8 ft)",
            qty_kind: "per_square",
            qty_factor: 3.125,
            waste: true,
            note: "1 board per 32 sq ft",
          },
          { item: "Plates & fasteners", qty_kind: "per_square", qty_factor: 0.1, waste: false },
        ],
      },
      {
        id: "membrane",
        title: "TPO membrane system",
        body: "Install a 60-mil TPO single-ply membrane, fully adhered with bonding adhesive, with every seam heat-welded and probed. Seams and repairs are finished with TPO cover strip.",
        items: [
          {
            item: "TPO membrane (10x100 ft roll)",
            qty_kind: "per_square",
            qty_factor: 0.1053,
            waste: true,
            note: "9.5 squares net per roll after 6-in seam laps (10 gross) — order by net",
          },
          {
            item: "Bonding adhesive",
            qty_kind: "per_square",
            qty_factor: 0.2,
            waste: false,
            note: "About 1 pail per 5 squares",
          },
          {
            item: "Seam tape / cover strip (100 ft)",
            qty_kind: "per_lf",
            qty_factor: 0.01,
            edge: "perimeter",
            waste: false,
          },
        ],
      },
      {
        id: "flashing",
        title: "Flashing & edge metal",
        body: "Install new drip edge / edge metal around the full perimeter and pre-formed TPO pipe boots at every penetration, welded into the membrane.",
        items: [
          {
            item: "Drip edge / edge metal (10 ft)",
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "perimeter",
            waste: false,
          },
          { item: "TPO pipe boots", qty_kind: "per_pipe", qty_factor: 1, waste: false },
        ],
      },
      { id: "closeout", title: "Permit, inspections & cleanup", body: CLOSEOUT_BODY, items: [] },
    ],
  },
  {
    system: "Flat Roof",
    name: "Flat Roof — standard replacement",
    waste_pct: 10,
    terms: SHARED_TERMS,
    sections: [
      { id: "tear-off", title: "Removal & deck preparation", body: TEAR_OFF_BODY, items: [] },
      {
        id: "base",
        title: "Base sheet & insulation",
        body: "Mechanically fasten an SBS fiberglass base sheet with tin caps and ring-shank nails. Where the assembly is insulated [insulated assembly — edit], install polyiso insulation board under the base sheet.",
        items: [
          {
            item: "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)",
            qty_kind: "per_square",
            qty_factor: 0.6775,
            waste: true,
            note: "About 1.48 squares net per roll — order by net",
          },
          {
            item: '1-5/8" Tin Caps & 1-1/4" Ring Shank Nails',
            qty_kind: "per_square",
            qty_factor: 0.1,
            waste: false,
          },
          {
            item: "Polyiso roof insulation board",
            qty_kind: "per_square",
            qty_factor: 3.125,
            waste: true,
            note: "Insulated assemblies — remove this line for uninsulated roofs",
          },
        ],
      },
      {
        id: "cap",
        title: "Modified bitumen cap sheet",
        body: "Torch-apply an SBS granulated cap sheet over the full roof, with laps welded and sealed. (A self-adhered cap sheet from the catalog can be substituted on jobs where torch work is not permitted [edit].) All flashing details are built with modified bitumen flashing cement.",
        items: [
          {
            item: "SBS Granulated Torch Cap Sheet (1 Sq)",
            qty_kind: "per_square",
            qty_factor: 1.0204,
            waste: true,
            note: "About 0.98 square net per roll — order by net",
          },
          {
            item: "Modified Bitumen Flashing Cement (5 Gal)",
            qty_kind: "per_square",
            qty_factor: 0.2,
            waste: false,
          },
        ],
      },
      {
        id: "flashing",
        title: "Edges, drains & flashing",
        body: "Install new drip edge around the full perimeter and W-valley metal where sloped sections drain onto the flat roof. Check every drain and scupper for free flow, flash all penetrations, and seal all joints with polyurethane roof sealant. [Cricket / tapered insulation to correct ponding — edit if included.]",
        items: [
          {
            item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "perimeter",
            waste: false,
          },
          {
            item: '16" W-Valley Metal Flashing (10ft)',
            qty_kind: "per_lf",
            qty_factor: 0.1,
            edge: "valley",
            waste: false,
          },
          {
            item: "Lead / Bullet Pipe Flashing Boots",
            qty_kind: "per_pipe",
            qty_factor: 1,
            waste: false,
          },
          {
            item: "Polyurethane Roof Sealant Tubes",
            qty_kind: "per_square",
            qty_factor: 0.1,
            waste: false,
          },
        ],
      },
      { id: "closeout", title: "Permit, inspections & cleanup", body: CLOSEOUT_BODY, items: [] },
    ],
  },
];

export function proposalTemplateSeedFor(system: ProposalSystem): ProposalTemplateSeed {
  const seed = PROPOSAL_TEMPLATE_SEEDS.find((s) => s.system === system);
  if (!seed) throw new Error(`No proposal template seed for ${system}`);
  return seed;
}

/** Turn a seed (catalog items referenced by name) into stored template
 *  content (catalog items referenced by id) using the live catalog. */
export function resolveSeedTemplate(
  seed: ProposalTemplateSeed,
  catalog: readonly ProposalCatalogEntry[],
): ProposalTemplateContent {
  const byName = new Map(
    catalog.filter((row) => row.system === seed.system).map((row) => [row.item, row]),
  );
  return {
    name: seed.name,
    waste_pct: seed.waste_pct,
    terms: seed.terms,
    sections: seed.sections.map((section) => ({
      id: section.id,
      title: section.title,
      body: section.body,
      items: section.items.map((item, index) => ({
        id: `${section.id}-${index + 1}`,
        catalog_id: byName.get(item.item)?.id ?? null,
        qty_kind: item.qty_kind,
        qty_factor: item.qty_factor,
        edge: item.edge ?? null,
        waste: item.waste,
        note: item.note ?? "",
        optional: item.optional ?? false,
      })),
    })),
  };
}
