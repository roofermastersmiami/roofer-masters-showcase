import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStripeClient, getConnectionApiKey } from "@/lib/stripe.server";

/**
 * Independence contract: server-side Stripe calls go straight to
 * api.stripe.com with Fredy's own keys. The Lovable connector gateway
 * (connector-gateway.lovable.dev) and LOVABLE_API_KEY are gone — losing
 * Lovable must never break payments.
 */

const ENV_KEYS = ["STRIPE_SANDBOX_API_KEY", "STRIPE_LIVE_API_KEY", "LOVABLE_API_KEY"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.STRIPE_SANDBOX_API_KEY = "sk_test_sandbox_fake";
  process.env.STRIPE_LIVE_API_KEY = "sk_live_fake";
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("createStripeClient (direct to Stripe)", () => {
  it("builds a client with only the Stripe key set — no LOVABLE_API_KEY needed", () => {
    expect(process.env.LOVABLE_API_KEY).toBeUndefined();
    const client = createStripeClient("sandbox");
    expect(client).toBeDefined();
  });

  it("targets Stripe's own API host, not a gateway", () => {
    const client = createStripeClient("live");
    expect(client.getApiField("host")).toBe("api.stripe.com");
    expect(client.getApiField("protocol")).toBe("https");
  });

  it("uses the environment's own key for each environment", () => {
    expect(getConnectionApiKey("sandbox")).toBe("sk_test_sandbox_fake");
    expect(getConnectionApiKey("live")).toBe("sk_live_fake");
  });

  it("fails loudly when the environment's key is missing", () => {
    delete process.env.STRIPE_LIVE_API_KEY;
    expect(() => createStripeClient("live")).toThrow("STRIPE_LIVE_API_KEY is not configured");
  });

  it("keeps the pinned API version", () => {
    const client = createStripeClient("sandbox");
    expect(client.getApiField("version")).toBe("2026-03-25.dahlia");
  });

  it("source carries no Lovable gateway or key references", () => {
    const source = readFileSync(resolve(__dirname, "../lib/stripe.server.ts"), "utf8");
    expect(source).not.toContain("connector-gateway.lovable.dev");
    expect(source).not.toContain("LOVABLE_API_KEY");
    expect(source).not.toContain("X-Connection-Api-Key");
  });
});
