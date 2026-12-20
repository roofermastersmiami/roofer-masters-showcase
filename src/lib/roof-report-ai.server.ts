import { z } from "zod";
import { ROOF_TYPES } from "./instant-estimate-schema";

/**
 * Roof-report AI extraction, direct to OpenAI.
 *
 * This used to run through Lovable's AI gateway (@lovable.dev/ai-gateway).
 * The request was already shaped like the OpenAI Responses API, so the
 * gateway was only a proxy: the same payload now goes straight to
 * api.openai.com with Fredy's own OPENAI_API_KEY. When the key is not set
 * the feature reports a clean "not configured" state instead of failing —
 * the rest of the CRM never depends on this being available.
 */

const num = { type: ["number", "null"] } as const;

export const extractedReportSchema = z.object({
  roof_type: z.enum(ROOF_TYPES).nullable(),
  area_sqft: z.number().nonnegative().nullable(),
  waste_pct: z.number().min(0).max(50).nullable(),
  ridge_lf: z.number().nonnegative().nullable(),
  hips_lf: z.number().nonnegative().nullable(),
  valleys_lf: z.number().nonnegative().nullable(),
  eaves_lf: z.number().nonnegative().nullable(),
  rakes_lf: z.number().nonnegative().nullable(),
  pipes: z.number().int().nonnegative().nullable(),
  pitch: z.string().nullable(),
  notes: z.string().max(600),
});
export type ExtractedReport = z.infer<typeof extractedReportSchema>;

export type RoofReportExtractionResult =
  | { ok: true; report: ExtractedReport }
  | { ok: false; error: string };

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

/** The model that reads the report. Override with OPENAI_ROOF_REPORT_MODEL. */
export function getRoofReportModel(): string {
  return process.env.OPENAI_ROOF_REPORT_MODEL || "gpt-5";
}

export function isRoofReportAiConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY);
}

const EXTRACTION_INSTRUCTIONS =
  "You read roof measurement reports (EagleView, Hover, RoofSnap, GAF QuickMeasure, hand sketches). Extract totals for the whole roof in feet / square feet. area_sqft = total roof area (convert squares x100). pipes = count of pipe/vent penetrations. waste_pct = the report's suggested waste if given. roof_type only if the report states the material, else null. Use null for anything not in the report; never guess. notes: short summary of pitch, facets and anything ambiguous.";

function buildRequestBody(data: { filename: string; mime: string; base64: string }) {
  const dataUrl = `data:${data.mime};base64,${data.base64}`;
  const file =
    data.mime === "application/pdf"
      ? { type: "input_file" as const, filename: data.filename, file_data: dataUrl }
      : { type: "input_image" as const, image_url: dataUrl, detail: "high" as const };
  return {
    model: getRoofReportModel(),
    instructions: EXTRACTION_INSTRUCTIONS,
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: "Extract the roof measurements from this report." },
          file,
        ],
      },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "roof_report",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: [
            "roof_type",
            "area_sqft",
            "waste_pct",
            "ridge_lf",
            "hips_lf",
            "valleys_lf",
            "eaves_lf",
            "rakes_lf",
            "pipes",
            "pitch",
            "notes",
          ],
          properties: {
            roof_type: { type: ["string", "null"], enum: [...ROOF_TYPES, null] },
            area_sqft: num,
            waste_pct: num,
            ridge_lf: num,
            hips_lf: num,
            valleys_lf: num,
            eaves_lf: num,
            rakes_lf: num,
            pipes: { type: ["integer", "null"] },
            pitch: { type: ["string", "null"] },
            notes: { type: "string" },
          },
        },
      },
    },
  };
}

type ResponsesApiBody = {
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
};

function responseText(body: ResponsesApiBody): string {
  if (typeof body.output_text === "string" && body.output_text) return body.output_text;
  return (body.output ?? [])
    .flatMap((o) => (o.type === "message" ? (o.content ?? []) : []))
    .map((c) => (c.type === "output_text" ? (c.text ?? "") : ""))
    .join("");
}

export async function extractRoofReportFromFile(
  data: { filename: string; mime: string; base64: string },
  fetchImpl: typeof fetch = fetch,
): Promise<RoofReportExtractionResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      error:
        "AI report reading is not set up on this server yet. Enter the measurements by hand, or ask the owner to add the OpenAI key.",
    };
  }

  let res: Response;
  try {
    res = await fetchImpl(OPENAI_RESPONSES_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildRequestBody(data)),
    });
  } catch (e) {
    console.error("roof report AI request failed", e);
    return {
      ok: false,
      error: "The AI service could not be reached. Please try again in a minute.",
    };
  }

  if (!res.ok) {
    console.error("roof report AI error", res.status);
    if (res.status === 401 || res.status === 403)
      return {
        ok: false,
        error: "The OpenAI key on this server was rejected. The owner needs to check the AI setup.",
      };
    if (res.status === 402)
      return {
        ok: false,
        error: "The OpenAI account is out of credit. Add funds in OpenAI billing and try again.",
      };
    if (res.status === 429)
      return { ok: false, error: "The AI is busy right now. Please try again in a minute." };
    return { ok: false, error: "The AI could not read this report. Try a clearer PDF or photo." };
  }

  let text: string;
  try {
    text = responseText((await res.json()) as ResponsesApiBody);
  } catch {
    return { ok: false, error: "Could not read measurements from this report." };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text || "{}");
  } catch {
    return { ok: false, error: "Could not read measurements from this report." };
  }
  const parsed = extractedReportSchema.safeParse(parsedJson);
  if (!parsed.success) return { ok: false, error: "Could not read measurements from this report." };
  return { ok: true, report: parsed.data };
}
