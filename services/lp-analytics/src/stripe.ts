// Minimal Stripe client (no SDK): Checkout Session create/retrieve, plus the two read-only calls
// the live-mode preflight needs (account, webhook endpoints), over fetch (form-encoded)
// + webhook signature check. fetch is injectable so tests never hit the network.
import { errors } from "@dub/errors";

const API = "https://api.stripe.com/v1";
/** Stripe's default replay window. */
export const STRIPE_TOLERANCE_SEC = 300;

export interface CheckoutLineItem {
  name: string;
  /** > 0 (free lines are not sent to Stripe). */
  unitAmountJpy: number;
  quantity: number;
}

export interface CheckoutSessionInput {
  orderId: string;
  lineItems: CheckoutLineItem[];
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
  /** unix seconds */
  expiresAt: number;
}

export interface CheckoutSession {
  id: string;
  url: string | null;
  /** "open" | "complete" | "expired" */
  status: string | null;
  /** "paid" | "unpaid" | "no_payment_required" */
  paymentStatus: string | null;
  clientReferenceId: string | null;
  /** Smallest currency unit (JPY = yen). */
  amountTotal: number | null;
  currency: string | null;
  paymentIntentId: string | null;
  livemode: boolean | null;
}

export interface StripeAccount {
  id: string;
  chargesEnabled: boolean;
  detailsSubmitted: boolean;
}

export interface StripeWebhookEndpoint {
  url: string;
  /** "enabled" | "disabled" */
  status: string;
  /** "*" = every event. */
  enabledEvents: string[];
}

export interface StripeClient {
  /** true = live key (sk_live_ / rk_live_). Events/sessions of the other mode are ignored. */
  readonly livemode: boolean;
  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSession>;
  getCheckoutSession(id: string): Promise<CheckoutSession>;
  /** GET /v1/account (preflight: can this account take charges?). */
  getAccount(): Promise<StripeAccount>;
  /** GET /v1/webhook_endpoints (preflight: is our endpoint registered in this mode?). */
  listWebhookEndpoints(): Promise<StripeWebhookEndpoint[]>;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type StripeMode = "test" | "live";

/** completed / async_payment_succeeded settle via payment_status; expired / async_payment_failed release. */
export const SESSION_EVENTS: ReadonlySet<string> = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);
export const RELEASE_EVENTS: ReadonlySet<string> = new Set(["checkout.session.expired", "checkout.session.async_payment_failed"]);
export const CHARGE_EVENTS: ReadonlySet<string> = new Set(["charge.refunded", "charge.dispute.created", "charge.dispute.closed"]);
/** What the webhook endpoint must be subscribed to (live preflight checks this). */
export const REQUIRED_WEBHOOK_EVENTS: readonly string[] = [...SESSION_EVENTS, ...CHARGE_EVENTS];

/** The mode a secret / restricted key belongs to; null = not a Stripe API key at all. */
export function keyMode(secretKey: string): StripeMode | null {
  if (/^(sk|rk)_live_/.test(secretKey)) return "live";
  if (/^(sk|rk)_test_/.test(secretKey)) return "test";
  return null;
}

export const isLiveKey = (secretKey: string): boolean => keyMode(secretKey) === "live";

/** The mode a Checkout Session id was created in (cs_live_ / cs_test_); null = unknown shape. */
export function sessionMode(sessionId: string | null | undefined): StripeMode | null {
  if (!sessionId) return null;
  if (sessionId.startsWith("cs_live_")) return "live";
  if (sessionId.startsWith("cs_test_")) return "test";
  return null;
}

/** Expandable field: id string or the expanded object. */
export function stripeId(v: unknown): string | null {
  if (typeof v === "string") return v;
  const id = (v as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : null;
}

export function toCheckoutSession(raw: unknown): CheckoutSession {
  const r = (raw ?? {}) as Record<string, unknown>;
  const s = (v: unknown): string | null => (typeof v === "string" ? v : null);
  return {
    id: s(r.id) ?? "",
    url: s(r.url),
    status: s(r.status),
    paymentStatus: s(r.payment_status),
    clientReferenceId: s(r.client_reference_id),
    amountTotal: typeof r.amount_total === "number" ? r.amount_total : null,
    currency: s(r.currency),
    paymentIntentId: stripeId(r.payment_intent),
    livemode: typeof r.livemode === "boolean" ? r.livemode : null,
  };
}

export function toAccount(raw: unknown): StripeAccount {
  const r = (raw ?? {}) as Record<string, unknown>;
  return { id: typeof r.id === "string" ? r.id : "", chargesEnabled: r.charges_enabled === true, detailsSubmitted: r.details_submitted === true };
}

export function toWebhookEndpoints(raw: unknown): StripeWebhookEndpoint[] {
  const data = (raw as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data.map((e0) => {
    const e = (e0 ?? {}) as Record<string, unknown>;
    return {
      url: typeof e.url === "string" ? e.url : "",
      status: typeof e.status === "string" ? e.status : "",
      enabledEvents: Array.isArray(e.enabled_events) ? e.enabled_events.filter((x): x is string => typeof x === "string") : [],
    };
  });
}

export function createStripeClient(secretKey: string, fetchFn: FetchFn = (i, init) => fetch(i, init)): StripeClient {
  const call = async (
    method: "GET" | "POST",
    path: string,
    form?: URLSearchParams,
    idempotencyKey?: string,
  ): Promise<unknown> => {
    let res: Response;
    try {
      res = await fetchFn(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${secretKey}`,
          ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
        ...(form ? { body: form.toString() } : {}),
      });
    } catch (cause) {
      throw errors.upstreamUnavailable("stripe", cause);
    }
    if (!res.ok) throw errors.upstreamUnavailable("stripe", new Error(`stripe ${method} ${path}: ${res.status}`));
    return res.json();
  };

  return {
    livemode: isLiveKey(secretKey),
    async createCheckoutSession(i) {
      const f = new URLSearchParams();
      f.set("mode", "payment");
      // Card only: delayed methods (e.g. konbini) complete with payment_status=unpaid and pay
      // after the 35-min seat hold, which would oversell and leave the order pending.
      f.set("payment_method_types[0]", "card");
      i.lineItems.forEach((l, n) => {
        f.set(`line_items[${n}][price_data][currency]`, "jpy");
        f.set(`line_items[${n}][price_data][unit_amount]`, String(l.unitAmountJpy));
        f.set(`line_items[${n}][price_data][product_data][name]`, l.name);
        f.set(`line_items[${n}][quantity]`, String(l.quantity));
      });
      f.set("customer_email", i.customerEmail);
      f.set("client_reference_id", i.orderId);
      f.set("metadata[order_id]", i.orderId);
      f.set("success_url", i.successUrl);
      f.set("cancel_url", i.cancelUrl);
      f.set("expires_at", String(i.expiresAt));
      f.set("locale", "ja");
      // A retried create for the same order returns the same session instead of a second one.
      return toCheckoutSession(await call("POST", "/checkout/sessions", f, `checkout-${i.orderId}`));
    },
    async getCheckoutSession(id) {
      return toCheckoutSession(await call("GET", `/checkout/sessions/${encodeURIComponent(id)}`));
    },
    async getAccount() {
      return toAccount(await call("GET", "/account"));
    },
    async listWebhookEndpoints() {
      return toWebhookEndpoints(await call("GET", "/webhook_endpoints?limit=100"));
    },
  };
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Stripe-Signature "t=..,v1=.." = HMAC-SHA256(secret, `${t}.${rawBody}`), |now - t| <= tolerance. */
export async function verifyStripeSignature(
  header: string | null | undefined,
  rawBody: string,
  secret: string,
  nowSec: number,
  toleranceSec = STRIPE_TOLERANCE_SEC,
): Promise<boolean> {
  if (!header || !secret) return false;
  let t: number | null = null;
  const v1s: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") t = Number.parseInt(v, 10);
    else if (k === "v1" && v) v1s.push(v.toLowerCase());
  }
  if (t === null || Number.isNaN(t) || v1s.length === 0) return false;
  if (Math.abs(nowSec - t) > toleranceSec) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${rawBody}`)));
  let ok = false;
  for (const v of v1s) if (timingSafeEqual(v, expected)) ok = true;
  return ok;
}

/** Test/helper: build a valid header for a body. */
export async function signStripePayload(rawBody: string, secret: string, tSec: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return `t=${tSec},v1=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${tSec}.${rawBody}`)))}`;
}
