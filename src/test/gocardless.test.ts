import { describe, expect, it } from "vitest";
import {
  buildGoCardlessAuthoriseUrl,
  deriveGoCardlessConnectState,
  goCardlessConnectReturnUrl,
  goCardlessVerificationLabel,
  isGoCardlessConnectUrl,
  isGoCardlessHostedUrl,
  signGoCardlessConnectState,
  verifyGoCardlessConnectState,
  type GoCardlessConnectRecord,
} from "@/lib/payments/gocardless";

/**
 * The pure half of the GoCardless partner integration: the
 * authorise-URL builder (spec §2.3 — endpoints per environment,
 * scope read_write, prefill, initial_view), the connect state
 * machine the settings page renders, the verification labels, and
 * the signed state token that carries a connect attempt across the
 * redirect (integrity proof only — the company is always
 * re-derived from the caller's membership on return).
 */

const COMPANY = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const SECRET = "test-client-secret-value";

function record(overrides: Partial<GoCardlessConnectRecord> = {}): GoCardlessConnectRecord {
  return {
    organisationId: "OR123",
    connectMethod: "oauth",
    verificationStatus: null,
    disconnectedAt: null,
    ...overrides,
  };
}

describe("buildGoCardlessAuthoriseUrl", () => {
  it("builds the sandbox authorise URL with every required parameter", () => {
    const url = new URL(
      buildGoCardlessAuthoriseUrl({
        environment: "sandbox",
        clientId: "client_123",
        redirectUri: "https://staging.example/gocardless-connect/return?env=sandbox",
        state: "signed-state",
        initialView: "signup",
        prefill: { email: "owner@example.com", organisationName: "Acme Roofing" },
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://connect-sandbox.gocardless.com/oauth/authorize",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client_123");
    expect(url.searchParams.get("scope")).toBe("read_write");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://staging.example/gocardless-connect/return?env=sandbox",
    );
    expect(url.searchParams.get("state")).toBe("signed-state");
    expect(url.searchParams.get("initial_view")).toBe("signup");
    expect(url.searchParams.get("prefill[email]")).toBe("owner@example.com");
    expect(url.searchParams.get("prefill[organisation_name]")).toBe("Acme Roofing");
    expect(url.searchParams.get("prefill[country_code]")).toBe("US");
  });

  it("uses the live connect host for the live environment and skips empty prefill", () => {
    const url = new URL(
      buildGoCardlessAuthoriseUrl({
        environment: "live",
        clientId: "client_123",
        redirectUri: "https://app.example/gocardless-connect/return?env=live",
        state: "signed-state",
        initialView: "login",
        prefill: { email: null, organisationName: null },
      }),
    );
    expect(url.origin).toBe("https://connect.gocardless.com");
    expect(url.searchParams.get("initial_view")).toBe("login");
    expect(url.searchParams.has("prefill[email]")).toBe(false);
    expect(url.searchParams.has("prefill[organisation_name]")).toBe(false);
  });
});

describe("deriveGoCardlessConnectState", () => {
  it("reports platform_not_configured before anything else", () => {
    expect(deriveGoCardlessConnectState(null, false)).toBe("platform_not_configured");
    expect(deriveGoCardlessConnectState(record({ verificationStatus: "successful" }), false)).toBe(
      "platform_not_configured",
    );
  });

  it("reports not_connected when the platform is configured but no record exists", () => {
    expect(deriveGoCardlessConnectState(null, true)).toBe("not_connected");
  });

  it("only reaches connected on GoCardless's own successful verification", () => {
    expect(deriveGoCardlessConnectState(record({ verificationStatus: "successful" }), true)).toBe(
      "connected",
    );
    expect(deriveGoCardlessConnectState(record({ verificationStatus: "in_review" }), true)).toBe(
      "verification_pending",
    );
    expect(
      deriveGoCardlessConnectState(record({ verificationStatus: "action_required" }), true),
    ).toBe("verification_pending");
    expect(deriveGoCardlessConnectState(record({ verificationStatus: null }), true)).toBe(
      "verification_pending",
    );
  });

  it("reports disconnected whenever the record carries a disconnect time", () => {
    expect(
      deriveGoCardlessConnectState(
        record({ verificationStatus: "successful", disconnectedAt: "2026-12-10T00:00:00Z" }),
        true,
      ),
    ).toBe("disconnected");
  });
});

describe("goCardlessVerificationLabel", () => {
  it("labels each GoCardless status in plain language", () => {
    expect(goCardlessVerificationLabel("successful")).toMatch(/Verified by GoCardless/);
    expect(goCardlessVerificationLabel("in_review")).toMatch(/reviewing your account/);
    expect(goCardlessVerificationLabel("action_required")).toMatch(/needs more information/);
    expect(goCardlessVerificationLabel(null)).toMatch(/waiting for GoCardless's first/);
    expect(goCardlessVerificationLabel("something_new")).toMatch(/waiting for GoCardless's first/);
  });
});

describe("host guards", () => {
  it("accepts only GoCardless connect hosts for authorise URLs", () => {
    expect(isGoCardlessConnectUrl("https://connect.gocardless.com/oauth/authorize?x=1")).toBe(true);
    expect(isGoCardlessConnectUrl("https://connect-sandbox.gocardless.com/oauth/authorize")).toBe(
      true,
    );
    expect(
      isGoCardlessConnectUrl("https://roofer-masters-crm.lovable.app/gocardless-connect/return"),
    ).toBe(false);
    expect(isGoCardlessConnectUrl("http://connect.gocardless.com/oauth/authorize")).toBe(false);
    expect(isGoCardlessConnectUrl("")).toBe(false);
    expect(isGoCardlessConnectUrl(null)).toBe(false);
    expect(isGoCardlessConnectUrl("not a url")).toBe(false);
  });

  it("accepts any gocardless.com host for hosted payment pages, nothing else", () => {
    expect(isGoCardlessHostedUrl("https://pay.gocardless.com/billing-requests/abc")).toBe(true);
    expect(isGoCardlessHostedUrl("https://pay-sandbox.gocardless.com/x")).toBe(true);
    expect(isGoCardlessHostedUrl("https://gocardless.com.evil.example/x")).toBe(false);
    expect(isGoCardlessHostedUrl("https://evil-gocardless.com/x")).toBe(false);
    expect(isGoCardlessHostedUrl("http://pay.gocardless.com/x")).toBe(false);
  });
});

describe("goCardlessConnectReturnUrl", () => {
  it("builds the registered return URL verbatim, query string included", () => {
    expect(goCardlessConnectReturnUrl("https://staging.example", "sandbox")).toBe(
      "https://staging.example/gocardless-connect/return?env=sandbox",
    );
    expect(goCardlessConnectReturnUrl("https://app.example", "live")).toBe(
      "https://app.example/gocardless-connect/return?env=live",
    );
  });
});

describe("signed connect state", () => {
  const payload = {
    companyId: COMPANY,
    userId: USER,
    environment: "sandbox" as const,
    nonce: "nonce-1",
    exp: 2_000_000_000,
  };

  it("round-trips a signed payload", async () => {
    const token = await signGoCardlessConnectState(payload, SECRET);
    expect(await verifyGoCardlessConnectState(token, SECRET, 1_900_000_000)).toEqual(payload);
  });

  it("rejects a tampered payload and a wrong secret", async () => {
    const token = await signGoCardlessConnectState(payload, SECRET);
    const [body = "", signature = ""] = token.split(".");
    const tamperedBody = `${body.startsWith("A") ? "B" : "A"}${body.slice(1)}`;
    expect(
      await verifyGoCardlessConnectState(`${tamperedBody}.${signature}`, SECRET, 1_900_000_000),
    ).toBeNull();
    expect(await verifyGoCardlessConnectState(token, "another-secret", 1_900_000_000)).toBeNull();
    expect(await verifyGoCardlessConnectState("garbage", SECRET, 1_900_000_000)).toBeNull();
    expect(await verifyGoCardlessConnectState("", SECRET, 1_900_000_000)).toBeNull();
  });

  it("rejects an expired payload", async () => {
    const token = await signGoCardlessConnectState(payload, SECRET);
    expect(await verifyGoCardlessConnectState(token, SECRET, 2_000_000_001)).toBeNull();
  });
});
