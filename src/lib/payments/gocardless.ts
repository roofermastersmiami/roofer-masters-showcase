import { GOCARDLESS_CONNECT, type PaymentEnvironment } from "./provider";

/**
 * GoCardless partner integration — the pure half (spec:
 * gocardless-partner-integration-spec.md §3.1, Dec 10, 2026).
 *
 * The platform is a registered GoCardless partner (app "Roofer
 * Masters CRM"). A company connects its own GoCardless organisation
 * by authorising the partner app on GoCardless's connect site; the
 * OAuth exchange returns a PERMANENT access token for that
 * organisation, stored in the shared credential store exactly like
 * a pasted token (provider 'gocardless', kind 'access_token'), so
 * the rail availability rules in provider.ts never changed. The
 * connected-account record lives in crm_company_gocardless_accounts
 * (migration 0122); the server half (API client, token exchange)
 * lives in gocardless.server.ts and gocardless-connect.functions.ts.
 *
 * This module is pure and browser-safe: the authorise-URL builder,
 * the connect state machine the settings page renders, the
 * plain-language verification labels, and the signed state token
 * that carries the connect attempt across the redirect (HMAC keyed
 * by the environment's client secret — integrity proof only; the
 * company is ALWAYS re-derived from the caller's own membership on
 * return, never trusted from the token).
 */

/** The GoCardless REST API coordinates (server client uses these). */
export const GOCARDLESS_API = {
  /** Pinned API version header value — still current per GoCardless docs (Dec 10, 2026). */
  version: "2015-07-06",
  baseUrl: {
    sandbox: "https://api-sandbox.gocardless.com",
    live: "https://api.gocardless.com",
  },
} as const;

/** One company's GoCardless connected-account record for one environment (migration 0122). */
export interface GoCardlessConnectRecord {
  /** GoCardless's organisation id for the connected account (null until known). */
  organisationId: string | null;
  /** How the connection was made: partner OAuth, or a pasted access token. */
  connectMethod: "oauth" | "token";
  /**
   * GoCardless's own creditor verification status — one of
   * "successful" | "in_review" | "action_required", or null when
   * GoCardless hasn't reported one yet. Never the CRM's guess.
   */
  verificationStatus: string | null;
  /** Set when the connection was disconnected (locally or by GoCardless's disconnected webhook). */
  disconnectedAt: string | null;
}

export const GOCARDLESS_CONNECT_STATES = [
  "platform_not_configured",
  "not_connected",
  "verification_pending",
  "connected",
  "disconnected",
] as const;
export type GoCardlessConnectState = (typeof GOCARDLESS_CONNECT_STATES)[number];

/**
 * The revenue-share disclosure, word for word as Fredy decided it
 * on Dec 14, 2026: the platform earns 10% of the fees GoCardless
 * charges on payments collected through this partner integration,
 * and subscribing companies are told so in exactly two places —
 * the billing terms on the Plan & billing page and this connect
 * screen, shown before a company connects. It deliberately does
 * NOT go in the GoCardless user guide. GoCardless's own published
 * requirements (go-live checklist, integration guide, partner
 * agreement) mandate no placement or wording for revenue share —
 * the only "show your users" rule in their docs covers app fees,
 * a different mechanism this platform does not use — so this
 * wording and placement are the platform's own decision. Both
 * surfaces render THIS constant so the sentence can never drift
 * between them.
 */
export const GOCARDLESS_REVENUE_SHARE_DISCLOSURE =
  "Roofer Masters CRM may receive a share of GoCardless's fees on payments processed through this integration. This does not change what you pay.";

/**
 * The state machine the settings page renders. Pure: derived from
 * the stored record plus whether the platform's partner app
 * credentials for the environment are configured at all. A company
 * only reaches "connected" when GoCardless itself reports the
 * creditor verification as successful — the CRM never promotes a
 * state on its own.
 */
export function deriveGoCardlessConnectState(
  record: GoCardlessConnectRecord | null,
  platformConfigured: boolean,
): GoCardlessConnectState {
  if (!platformConfigured) return "platform_not_configured";
  if (!record) return "not_connected";
  if (record.disconnectedAt) return "disconnected";
  if (record.verificationStatus === "successful") return "connected";
  return "verification_pending";
}

/** Plain-language labels for GoCardless's creditor verification statuses. */
export function goCardlessVerificationLabel(verificationStatus: string | null): string {
  switch (verificationStatus) {
    case "successful":
      return "Verified by GoCardless — bank payments can run on this account.";
    case "in_review":
      return "GoCardless is reviewing your account. This usually clears on its own.";
    case "action_required":
      return "GoCardless needs more information from you before bank payments can run — check your GoCardless dashboard.";
    default:
      return "Connected to GoCardless — waiting for GoCardless's first verification report.";
  }
}

/**
 * Build the partner authorise URL the owner is sent to (spec §2.3).
 * The redirect URI must match one registered on the partner app
 * EXACTLY, query string included — callers pass the return route
 * URL for the environment, unchanged. Parameters per GoCardless's
 * OAuth reference: scope read_write (the integration creates
 * mandates and payments), initial_view matching the button the
 * owner clicked, and prefill from the company profile so the
 * GoCardless sign-up starts half-filled.
 */
export function buildGoCardlessAuthoriseUrl(input: {
  environment: PaymentEnvironment;
  clientId: string;
  redirectUri: string;
  state: string;
  initialView: "signup" | "login";
  prefill?: { email?: string | null; organisationName?: string | null };
}): string {
  const url = new URL(GOCARDLESS_CONNECT.connect[input.environment].authoriseUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("scope", "read_write");
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("initial_view", input.initialView);
  if (input.prefill?.email) url.searchParams.set("prefill[email]", input.prefill.email);
  if (input.prefill?.organisationName)
    url.searchParams.set("prefill[organisation_name]", input.prefill.organisationName);
  url.searchParams.set("prefill[country_code]", "US");
  url.searchParams.set("prefill[creditor_type]", "company");
  return url.toString();
}

/** The hosts GoCardless itself serves partner connect flows from. */
const GOCARDLESS_CONNECT_HOSTS: ReadonlySet<string> = new Set([
  "connect.gocardless.com",
  "connect-sandbox.gocardless.com",
]);

/**
 * Whether a value is safe to hand the browser as a GoCardless
 * redirect target: an absolute https URL on GoCardless's own
 * connect hosts. Mirrors isStripeHostedUrl's discipline — a minted
 * link is asserted before it is shown or followed, so a malformed
 * provider response surfaces a real error instead of navigating
 * the owner nowhere.
 */
export function isGoCardlessConnectUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.trim() === "") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && GOCARDLESS_CONNECT_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/** The return route path for an environment, query string included (registered verbatim on the app). */
export function goCardlessConnectReturnUrl(
  origin: string,
  environment: PaymentEnvironment,
): string {
  return `${origin}/gocardless-connect/return?env=${environment}`;
}

/**
 * Whether a value is safe to hand a browser as a GoCardless-hosted
 * page: an absolute https URL on any gocardless.com host. Billing
 * Request Flow authorisation URLs live on GoCardless's payment
 * pages (a different host family from the connect site), so flow
 * surfaces assert with this broader guard — same discipline as
 * isGoCardlessConnectUrl: a provider response on any other host is
 * a broken mint and surfaces as an error, never a navigation.
 */
export function isGoCardlessHostedUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.trim() === "") return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "gocardless.com" || parsed.hostname.endsWith(".gocardless.com"))
    );
  } catch {
    return false;
  }
}

/**
 * The signed state token carried across the OAuth redirect.
 * Payload: who started the attempt, for which company and
 * environment, a nonce, and an expiry. The signature is
 * HMAC-SHA256 keyed by the environment's partner client secret, so
 * no extra env var is needed and a token minted for one environment
 * can never verify under the other. The token proves the attempt
 * wasn't tampered with — it is NEVER the source of the company:
 * the return handler re-derives the company from the signed-in
 * caller's membership and requires it to match.
 */
export interface GoCardlessConnectStatePayload {
  companyId: string;
  userId: string;
  environment: PaymentEnvironment;
  nonce: string;
  /** Expiry, epoch seconds. */
  exp: number;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(text: string): Uint8Array {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return new Uint8Array(signature);
}

export async function signGoCardlessConnectState(
  payload: GoCardlessConnectStatePayload,
  clientSecret: string,
): Promise<string> {
  const body = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await hmacSha256(clientSecret, body);
  return `${body}.${base64UrlEncode(signature)}`;
}

/** Verify a state token; returns the payload, or null for any forgery, damage or expiry. */
export async function verifyGoCardlessConnectState(
  token: string,
  clientSecret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<GoCardlessConnectStatePayload | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const body = parts[0];
  const signature = parts[1];
  if (!body || !signature) return null;
  let expected: Uint8Array;
  let provided: Uint8Array;
  try {
    expected = await hmacSha256(clientSecret, body);
    provided = base64UrlDecode(signature);
  } catch {
    return null;
  }
  if (expected.length !== provided.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= (expected[i] ?? 0) ^ (provided[i] ?? 0);
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(body)),
    ) as GoCardlessConnectStatePayload;
    if (
      typeof payload.companyId !== "string" ||
      typeof payload.userId !== "string" ||
      (payload.environment !== "sandbox" && payload.environment !== "live") ||
      typeof payload.nonce !== "string" ||
      typeof payload.exp !== "number" ||
      payload.exp < nowSeconds
    )
      return null;
    return payload;
  } catch {
    return null;
  }
}
