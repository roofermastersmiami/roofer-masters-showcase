import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  extractRoofReportFromFile,
  getRoofReportModel,
  isRoofReportAiConfigured,
} from "@/lib/roof-report-ai.server";

/**
 * Roof-report extraction talks to OpenAI directly with the server's own
 * OPENAI_API_KEY (the Lovable AI gateway is gone). Both configuration
 * paths are covered: no key -> a clean "not set up" result and no network
 * call; key present -> a Responses API call whose structured output is
 * parsed into the report shape.
 */

const UPLOAD = { filename: "report.pdf", mime: "application/pdf", base64: "aGVsbG8=" };

const REPORT_JSON = JSON.stringify({
  roof_type: "Metal Roof",
  area_sqft: 2450,
  waste_pct: 12,
  ridge_lf: 48,
  hips_lf: 22,
  valleys_lf: 18,
  eaves_lf: 120,
  rakes_lf: 64,
  pipes: 5,
  pitch: "6/12",
  notes: "Two facets.",
});

function responsesBody(text: string) {
  return {
    output: [{ type: "message", content: [{ type: "output_text", text }] }],
  };
}

const savedKey = process.env.OPENAI_API_KEY;
const savedModel = process.env.OPENAI_ROOF_REPORT_MODEL;

beforeEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_ROOF_REPORT_MODEL;
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  if (savedModel === undefined) delete process.env.OPENAI_ROOF_REPORT_MODEL;
  else process.env.OPENAI_ROOF_REPORT_MODEL = savedModel;
  vi.restoreAllMocks();
});

describe("extractRoofReportFromFile without OPENAI_API_KEY", () => {
  it("reports not-configured and never calls the network", async () => {
    expect(isRoofReportAiConfigured()).toBe(false);
    const fetchImpl = vi.fn();
    const result = await extractRoofReportFromFile(UPLOAD, fetchImpl as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("not set up");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("extractRoofReportFromFile with OPENAI_API_KEY", () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = "sk-openai-fake";
  });

  it("posts the Responses payload to api.openai.com and parses the report", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => responsesBody(REPORT_JSON),
    }));
    const result = await extractRoofReportFromFile(UPLOAD, fetchImpl as never);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.area_sqft).toBe(2450);
      expect(result.report.roof_type).toBe("Metal Roof");
      expect(result.report.pipes).toBe(5);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-openai-fake");
    const body = JSON.parse(init.body as string) as {
      model: string;
      text: { format: { type: string; strict: boolean } };
      input: Array<{ content: Array<{ type: string }> }>;
    };
    expect(body.model).toBe(getRoofReportModel());
    expect(body.text.format.type).toBe("json_schema");
    expect(body.text.format.strict).toBe(true);
    expect(body.input[0].content[1].type).toBe("input_file");
  });

  it("maps a 429 to the busy message", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }));
    const result = await extractRoofReportFromFile(UPLOAD, fetchImpl as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("busy");
  });

  it("maps a 402 to the out-of-credit message", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 402, json: async () => ({}) }));
    const result = await extractRoofReportFromFile(UPLOAD, fetchImpl as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("out of credit");
  });

  it("maps a 401 to the key-rejected message", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }));
    const result = await extractRoofReportFromFile(UPLOAD, fetchImpl as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("rejected");
  });

  it("treats unparseable model output as a clean failure, not a crash", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => responsesBody("not json at all"),
    }));
    const result = await extractRoofReportFromFile(UPLOAD, fetchImpl as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("Could not read measurements");
  });

  it("treats a network failure as a clean failure, not a crash", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("socket hang up");
    });
    const result = await extractRoofReportFromFile(UPLOAD, fetchImpl as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("could not be reached");
  });
});
