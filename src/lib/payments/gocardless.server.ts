// tenant-audit: reviewed — the GoCardless partner API client and
// the server-side store for connected-account records (migration
// 0122). Tokens are read from the shared credential store with the
// service_role client ONLY inside this module and the connect
// functions, are handed straight to the GoCardless API as Bearer
// credentials, and are never logged or returned to a browser.
// Connected-account records and platform billing links are keyed by
// company ids established from authenticated membership (connect
// functions) or resolved FROM stored records (the webhook resolves
// the company from the event's organisation id, never from event
// metadata it doesn't verify against the API).
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { GOCARDLESS_API, type GoCardlessConnectRecord } from "./gocardless";
import { GOCARDLESS_CONNECT, type PaymentEnvironment } from "./provider";

const admin = supabaseAdmin as unknown as SupabaseClient;

/* ------------------------------------------------------------------ */
/* Platform configuration (env existence only — values never leave)    */
/* ------------------------------------------------------------------ */

export interface GoCardlessPartnerConfig {
  clientId: string;
  clientSecret: string;
}

/** The partner app credentials for one environment, or null when
 * the platform hasn't configured that environment's app yet. */
export function goCardlessPartnerConfig(
  environment: PaymentEnvironment,
): GoCardlessPartnerConfig | null {
  const clientId =
    environment === "sandbox"
      ? process.env["GOCARDLESS_SANDBOX_CLIENT_ID"]
      : process.env["GOCARDLESS_LIVE_CLIENT_ID"];
  const clientSecret =
    environment === "sandbox"
      ? process.env["GOCARDLESS_SANDBOX_CLIENT_SECRET"]
      : process.env["GOCARDLESS_LIVE_CLIENT_SECRET"];
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function goCardlessPartnerConfigured(environment: PaymentEnvironment): boolean {
  return goCardlessPartnerConfig(environment) !== null;
}

/** The webhook endpoint signing secret for one environment's app. */
export function goCardlessWebhookSecret(environment: PaymentEnvironment): string | null {
  const secret =
    environment === "sandbox"
      ? process.env["GOCARDLESS_SANDBOX_WEBHOOK_SECRET"]
      : process.env["GOCARDLESS_LIVE_WEBHOOK_SECRET"];
  return secret || null;
}

/**
 * Roofer Masters' OWN GoCardless access token for one environment —
 * role (a) platform billing only (spec §3.4). Platform-level, like
 * the Stripe gateway keys; never a company's credential.
 */
export function goCardlessPlatformToken(environment: PaymentEnvironment): string | null {
  const token =
    environment === "sandbox"
      ? process.env["GOCARDLESS_PLATFORM_SANDBOX_ACCESS_TOKEN"]
      : process.env["GOCARDLESS_PLATFORM_LIVE_ACCESS_TOKEN"];
  return token || null;
}

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export class GoCardlessApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GoCardlessApiError";
    this.status = status;
  }
}

/** GoCardless's own error message, when the failure is one of theirs. */
export function getGoCardlessErrorMessage(error: unknown): string {
  if (error instanceof GoCardlessApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "GoCardless request failed";
}

/* ------------------------------------------------------------------ */
/* The API client (mirrors stripe.server.ts's shape)                   */
/* ------------------------------------------------------------------ */

interface GoCardlessErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number | string;
    errors?: Array<{ field?: string; message?: string }>;
  };
}

export interface GoCardlessClient {
  readonly environment: PaymentEnvironment;
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown, options?: { idempotencyKey?: string }): Promise<T>;
}

/**
 * A fetch client for one environment acting on ONE organisation's
 * behalf (the Bearer token decides whose). Every request carries
 * the pinned GoCardless-Version header; creates carry an
 * Idempotency-Key so a retried create replays instead of doubling
 * (GoCardless honours the header on POST creates).
 */
export function createGoCardlessClient(
  environment: PaymentEnvironment,
  accessToken: string,
): GoCardlessClient {
  const base = GOCARDLESS_API.baseUrl[environment];
  async function request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "GoCardless-Version": GOCARDLESS_API.version,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const errorBody = (parsed ?? {}) as GoCardlessErrorBody;
      const detail = errorBody.error?.errors
        ?.map((entry) => entry.message)
        .filter(Boolean)
        .join("; ");
      const message = errorBody.error?.message ?? `GoCardless request failed (${response.status})`;
      throw new GoCardlessApiError(response.status, detail ? `${message}: ${detail}` : message);
    }
    return parsed as T;
  }
  return {
    environment,
    get: <T>(path: string) => request<T>("GET", path),
    post: <T>(path: string, body: unknown, options?: { idempotencyKey?: string }) =>
      request<T>("POST", path, body, options?.idempotencyKey ?? crypto.randomUUID()),
  };
}

/** Role (a) variant: a client acting on the PLATFORM's own
 * GoCardless account, or null when no platform token is set. */
export function createPlatformGoCardlessClient(
  environment: PaymentEnvironment,
): GoCardlessClient | null {
  const token = goCardlessPlatformToken(environment);
  return token ? createGoCardlessClient(environment, token) : null;
}

/**
 * The company's stored GoCardless access token (either provenance —
 * OAuth or pasted; the store doesn't distinguish and the rail
 * doesn't care). SERVER-SIDE ONLY: the value is read here and in
 * the connect functions, used as an API Bearer credential, and
 * never returned from any server function.
 */
export async function loadCompanyGoCardlessToken(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<string | null> {
  try {
    const { data, error } = await admin
      .from("crm_company_payment_credentials")
      .select("secret_value")
      .eq("company_id", companyId)
      .eq("provider", "gocardless")
      .eq("credential_kind", "access_token")
      .eq("environment", environment)
      .maybeSingle();
    if (error || !data) return null;
    const value = (data as { secret_value?: string }).secret_value;
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Role (b) variant: a client acting on the COMPANY's own
 * GoCardless account, or null when the company hasn't connected. */
export async function createCompanyGoCardlessClient(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<GoCardlessClient | null> {
  const token = await loadCompanyGoCardlessToken(companyId, environment);
  return token ? createGoCardlessClient(environment, token) : null;
}

/** Existence-only credential check (no secret value is selected). */
export async function hasCompanyGoCardlessCredential(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from("crm_company_payment_credentials")
      .select("company_id")
      .eq("company_id", companyId)
      .eq("provider", "gocardless")
      .eq("credential_kind", "access_token")
      .eq("environment", environment)
      .maybeSingle();
    return !error && Boolean(data);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* OAuth code exchange                                                 */
/* ------------------------------------------------------------------ */

export interface GoCardlessTokenExchange {
  accessToken: string;
  organisationId: string;
}

/**
 * Exchange an authorisation code for the permanent access token +
 * organisation id (spec §2.3). The client secret participates here
 * and nowhere else; it never reaches a browser.
 */
export async function exchangeGoCardlessCode(
  environment: PaymentEnvironment,
  code: string,
  redirectUri: string,
): Promise<GoCardlessTokenExchange> {
  const config = goCardlessPartnerConfig(environment);
  if (!config) throw new Error("GoCardless connecting isn't switched on for the platform yet.");
  const response = await fetch(GOCARDLESS_CONNECT.connect[environment].tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });
  const parsed = (await response.json().catch(() => null)) as {
    access_token?: string;
    organisation_id?: string;
    error?: string;
    error_description?: string;
  } | null;
  if (!response.ok || !parsed?.access_token || !parsed.organisation_id) {
    throw new Error(
      parsed?.error_description ??
        parsed?.error ??
        "GoCardless didn't complete the connection. Try connecting again.",
    );
  }
  return { accessToken: parsed.access_token, organisationId: parsed.organisation_id };
}

/* ------------------------------------------------------------------ */
/* Resource shapes the integration reads                               */
/* ------------------------------------------------------------------ */

export interface GoCardlessCreditor {
  id: string;
  verification_status?: string | null;
}

export interface GoCardlessBillingRequest {
  id: string;
  status?: string;
  metadata?: Record<string, string> | null;
  links?: {
    customer?: string;
    mandate_request_mandate?: string;
    payment_request_payment?: string;
  } | null;
}

export interface GoCardlessPayment {
  id: string;
  amount?: number;
  currency?: string;
  status?: string;
  metadata?: Record<string, string> | null;
  links?: {
    mandate?: string;
    creditor?: string;
    payout?: string;
    subscription?: string;
  } | null;
}

export interface GoCardlessMandate {
  id: string;
  status?: string;
  metadata?: Record<string, string> | null;
  links?: { customer?: string; creditor?: string } | null;
}

export interface GoCardlessSubscription {
  id: string;
  status?: string;
  amount?: number;
  currency?: string;
  links?: { mandate?: string } | null;
}

/** The connected organisation's own creditor — the verification
 * status GoCardless reports for it is the connect state machine's
 * truth (a token's organisation has exactly one creditor: itself). */
export async function getOwnGoCardlessCreditor(
  client: GoCardlessClient,
): Promise<GoCardlessCreditor | null> {
  const result = await client.get<{ creditors?: GoCardlessCreditor[] }>("/creditors?limit=1");
  return result.creditors?.[0] ?? null;
}

export async function getGoCardlessBillingRequest(
  client: GoCardlessClient,
  id: string,
): Promise<GoCardlessBillingRequest> {
  const result = await client.get<{ billing_requests: GoCardlessBillingRequest }>(
    `/billing_requests/${id}`,
  );
  return result.billing_requests;
}

export async function getGoCardlessPayment(
  client: GoCardlessClient,
  id: string,
): Promise<GoCardlessPayment> {
  const result = await client.get<{ payments: GoCardlessPayment }>(`/payments/${id}`);
  return result.payments;
}

export async function getGoCardlessMandate(
  client: GoCardlessClient,
  id: string,
): Promise<GoCardlessMandate> {
  const result = await client.get<{ mandates: GoCardlessMandate }>(`/mandates/${id}`);
  return result.mandates;
}

export async function getGoCardlessSubscription(
  client: GoCardlessClient,
  id: string,
): Promise<GoCardlessSubscription> {
  const result = await client.get<{ subscriptions: GoCardlessSubscription }>(
    `/subscriptions/${id}`,
  );
  return result.subscriptions;
}

/* ------------------------------------------------------------------ */
/* Connected-account records (migration 0122)                          */
/* ------------------------------------------------------------------ */

interface GoCardlessAccountRow {
  gocardless_organisation_id: string | null;
  connect_method: string;
  verification_status: string | null;
  disconnected_at: string | null;
}

export async function loadGoCardlessConnectRecord(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<GoCardlessConnectRecord | null> {
  try {
    const { data, error } = await admin
      .from("crm_company_gocardless_accounts")
      .select("gocardless_organisation_id,connect_method,verification_status,disconnected_at")
      .eq("company_id", companyId)
      .eq("environment", environment)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as GoCardlessAccountRow;
    return {
      organisationId: row.gocardless_organisation_id,
      connectMethod: row.connect_method === "token" ? "token" : "oauth",
      verificationStatus: row.verification_status,
      disconnectedAt: row.disconnected_at,
    };
  } catch {
    return null;
  }
}

/** Upsert a company's connected-account record (service_role only —
 * the table grants authenticated no write access at all). */
export async function saveGoCardlessConnectRecord(
  companyId: string,
  environment: PaymentEnvironment,
  record: GoCardlessConnectRecord,
): Promise<void> {
  const { error } = await admin.from("crm_company_gocardless_accounts").upsert(
    {
      company_id: companyId,
      environment,
      gocardless_organisation_id: record.organisationId,
      connect_method: record.connectMethod,
      verification_status: record.verificationStatus,
      disconnected_at: record.disconnectedAt,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id,environment" },
  );
  if (error) throw new Error("Could not save the GoCardless connection record");
}

/** Resolve the company an organisation belongs to (webhook path):
 * the ONLY direction the webhook trusts — organisation id first,
 * company from the stored record, never from event payload claims. */
export async function findGoCardlessCompanyByOrganisation(
  organisationId: string,
): Promise<{ companyId: string; environment: PaymentEnvironment } | null> {
  try {
    const { data, error } = await admin
      .from("crm_company_gocardless_accounts")
      .select("company_id,environment")
      .eq("gocardless_organisation_id", organisationId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as { company_id: string; environment: PaymentEnvironment };
    return { companyId: row.company_id, environment: row.environment };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Platform billing links — role (a) (migration 0122)                  */
/* ------------------------------------------------------------------ */

export interface PlatformGcBillingLink {
  customerId: string | null;
  mandateId: string | null;
  subscriptionId: string | null;
  mandateStatus: string | null;
}

export async function loadPlatformGcBillingLink(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<PlatformGcBillingLink | null> {
  try {
    const { data, error } = await admin
      .from("crm_platform_gc_billing")
      .select(
        "gocardless_customer_id,gocardless_mandate_id,gocardless_subscription_id,mandate_status",
      )
      .eq("company_id", companyId)
      .eq("environment", environment)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as {
      gocardless_customer_id: string | null;
      gocardless_mandate_id: string | null;
      gocardless_subscription_id: string | null;
      mandate_status: string | null;
    };
    return {
      customerId: row.gocardless_customer_id,
      mandateId: row.gocardless_mandate_id,
      subscriptionId: row.gocardless_subscription_id,
      mandateStatus: row.mandate_status,
    };
  } catch {
    return null;
  }
}

export async function savePlatformGcBillingLink(
  companyId: string,
  environment: PaymentEnvironment,
  link: PlatformGcBillingLink,
): Promise<void> {
  const { error } = await admin.from("crm_platform_gc_billing").upsert(
    {
      company_id: companyId,
      environment,
      gocardless_customer_id: link.customerId,
      gocardless_mandate_id: link.mandateId,
      gocardless_subscription_id: link.subscriptionId,
      mandate_status: link.mandateStatus,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id,environment" },
  );
  if (error) throw new Error("Could not save the platform billing link");
}

/** Resolve the company a platform-billing mandate belongs to
 * (webhook path for role (a) events, whose organisation is the
 * PLATFORM's own — routing is by the mandate/payment/subscription
 * id in the link table instead). */
export async function findPlatformGcBillingByMandate(
  mandateId: string,
): Promise<{ companyId: string; environment: PaymentEnvironment } | null> {
  try {
    const { data, error } = await admin
      .from("crm_platform_gc_billing")
      .select("company_id,environment")
      .eq("gocardless_mandate_id", mandateId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as { company_id: string; environment: PaymentEnvironment };
    return { companyId: row.company_id, environment: row.environment };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Webhook verification + dedupe                                       */
/* ------------------------------------------------------------------ */

/**
 * Verify a webhook delivery: HMAC-SHA256 (hex) of the raw body
 * against the app's webhook secret, in the Webhook-Signature
 * header (spec §2.4). Constant-time comparison.
 */
export async function verifyGoCardlessWebhookSignature(
  rawBody: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const expected = [...new Uint8Array(mac)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++)
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

/**
 * Record a webhook event in the dedupe ledger. Returns true when
 * the event is NEW (process it), false when this delivery is a
 * repeat (GoCardless delivers at-least-once). The organisations/
 * disconnected event carries a null id — callers pass a synthetic
 * key for it so a redelivery still dedupes.
 */
export async function recordGoCardlessWebhookEvent(input: {
  eventId: string;
  organisationId: string | null;
  resourceType: string | null;
  action: string | null;
}): Promise<boolean> {
  const { error } = await admin.from("crm_gocardless_webhook_events").insert({
    event_id: input.eventId,
    organisation_id: input.organisationId,
    resource_type: input.resourceType,
    action: input.action,
  });
  if (!error) return true;
  // A primary-key conflict is the dedupe hit; anything else is a
  // real failure the caller should hear about.
  if ((error as { code?: string }).code === "23505") return false;
  throw new Error("Could not record the GoCardless webhook event");
}
