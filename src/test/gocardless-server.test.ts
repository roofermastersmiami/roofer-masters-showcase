import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The server half of the GoCardless partner integration: the API
 * client's wire discipline (Bearer token, pinned version header,
 * idempotency keys on creates, GoCardless's own error messages),
 * the platform configuration reads (existence only), and webhook
 * signature verification. The database is mocked out — these tests
 * never touch it; record load/save follows the same tolerant
 * pattern as the Stripe Connect records and is covered by the
 * migration test + the tenant audit.
 */

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      throw new Error("database is not used by the client tests");
    },
    auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
  },
}));

import {
  createGoCardlessClient,
  getGoCardlessErrorMessage,
  goCardlessPartnerConfigured,
  goCardlessPlatformToken,
  verifyGoCardlessWebhookSignature,
  GoCardlessApiError,
} from "@/lib/payments/gocardless.server";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

describe("createGoCardlessClient", () => {
  it("sends the Bearer token and the pinned version header to the sandbox base", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { creditors: [{ id: "CR123" }] }));
    const client = createGoCardlessClient("sandbox", "sandbox_token_value");
    const result = await client.get<{ creditors: Array<{ id: string }> }>("/creditors?limit=1");
    expect(result.creditors[0]?.id).toBe("CR123");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api-sandbox.gocardless.com/creditors?limit=1");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer sandbox_token_value");
    expect(headers["GoCardless-Version"]).toBe("2015-07-06");
    expect(headers["Idempotency-Key"]).toBeUndefined();
  });

  it("uses the live base and attaches an idempotency key to creates", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { payments: { id: "PM123" } }));
    const client = createGoCardlessClient("live", "live_token_value");
    await client.post("/payments", { amount: 100 }, { idempotencyKey: "key-1" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.gocardless.com/payments");
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("key-1");
  });

  it("generates an idempotency key when the caller doesn't supply one", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { refunds: { id: "RF123" } }));
    const client = createGoCardlessClient("sandbox", "sandbox_token_value");
    await client.post("/refunds", { amount: 100 });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("surfaces GoCardless's own error message, with field details", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(422, {
        error: {
          message: "Validation failed",
          errors: [{ field: "amount", message: "must be greater than 0" }],
        },
      }),
    );
    const client = createGoCardlessClient("sandbox", "sandbox_token_value");
    const failure = await client.post("/payments", { amount: 0 }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GoCardlessApiError);
    expect(getGoCardlessErrorMessage(failure)).toBe("Validation failed: must be greater than 0");
    expect((failure as GoCardlessApiError).status).toBe(422);
  });
});

describe("platform configuration reads", () => {
  it("reports the partner app configured only when both halves exist", () => {
    vi.stubEnv("GOCARDLESS_SANDBOX_CLIENT_ID", "id");
    expect(goCardlessPartnerConfigured("sandbox")).toBe(false);
    vi.stubEnv("GOCARDLESS_SANDBOX_CLIENT_SECRET", "secret");
    expect(goCardlessPartnerConfigured("sandbox")).toBe(true);
    expect(goCardlessPartnerConfigured("live")).toBe(false);
  });

  it("reads the platform token per environment, null when unset", () => {
    expect(goCardlessPlatformToken("sandbox")).toBeNull();
    vi.stubEnv("GOCARDLESS_PLATFORM_SANDBOX_ACCESS_TOKEN", "sandbox_platform");
    expect(goCardlessPlatformToken("sandbox")).toBe("sandbox_platform");
    expect(goCardlessPlatformToken("live")).toBeNull();
  });
});

describe("verifyGoCardlessWebhookSignature", () => {
  async function sign(body: string, secret: string): Promise<string> {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
    return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  it("accepts a correctly signed body and rejects everything else", async () => {
    const body = JSON.stringify({ events: [{ id: "EV123" }] });
    const signature = await sign(body, "webhook-secret");
    expect(await verifyGoCardlessWebhookSignature(body, signature, "webhook-secret")).toBe(true);
    expect(await verifyGoCardlessWebhookSignature(body, signature, "wrong-secret")).toBe(false);
    expect(await verifyGoCardlessWebhookSignature(`${body} `, signature, "webhook-secret")).toBe(
      false,
    );
    expect(await verifyGoCardlessWebhookSignature(body, "deadbeef", "webhook-secret")).toBe(false);
  });
});
