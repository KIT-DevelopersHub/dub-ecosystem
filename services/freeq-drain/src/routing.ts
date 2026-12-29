// The ONE source of truth for topic -> destination on the shared freeq outbox.
//
// Why this exists: on the shared dub-core outbox every producer's rows live in the SAME
// freeq_outbox table. A per-service drain (the retired design) claimed ALL due rows but
// only understood its own topics, and for a FOREIGN/unknown topic it RETURNED — which
// @dub/freeq treats as a successful delivery and marks the row `done` (ACK). That silent
// ack DROPPED another service's message (the mis-ack data-loss bug).
//
// The fix: this map is the single authority. A topic either DELIVERS to a named service
// binding + path, or DEFERS. `routeFor` DEFAULTS to DEFER for any topic not in the map,
// and a deferral THROWS `OutboxDeferral` — so @dub/freeq keeps the row `pending`
// (durable, retried with backoff, NEVER acked). No topic is ever dropped by not knowing
// about it.
import type { Fetcher } from "@cloudflare/workers-types";
import type { Deliver, OutboxRow } from "@dub/freeq";
import { HDR_INTERNAL, INTERNAL_HEADER_VALUE } from "@dub/observability";
import { SERVICE_BINDING_ORIGIN } from "@dub/http";
import { identity } from "@dub/types";
import type { Env, ServiceBindingName } from "./env";

export const AUDIT_ASYNC_PATH = "/internal/audit-async";
export const EVENTS_ASYNC_PATH = "/internal/events-async";

// Thrown for topics with no live consumer route (explicit defer or the default). Keeps
// the outbox row pending/durable — it is redelivered on the next drain, never acked.
export class OutboxDeferral extends Error {
  constructor(topic: string) {
    super(`freeq-drain: no live consumer route for topic "${topic}"; row retained pending`);
    this.name = "OutboxDeferral";
  }
}

// A delivering route: POST the row payload verbatim (JSON) to `binding` at `path`, with
// the x-dub-internal Service-Binding marker. A non-2xx THROWS -> the row is retried with
// backoff and never lost.
export interface DeliverRoute {
  kind: "deliver";
  binding: ServiceBindingName;
  path: string;
  // No per-route origin: every delivery uses SERVICE_BINDING_ORIGIN (@dub/http), the same
  // host consumers that also serve workers.dev check for. A per-route "https://<name>"
  // used to be free text here and gantt-service 404'd it for weeks (#836).
  // Staleness TTL for USER-FACING side effects (inbox/push/email, auto-reply mail). A row
  // older than this is retired as `failed` ("expired: ...") instead of delivered, so a drain
  // that stalls and later recovers can never mail/push people about weeks-old events.
  // Omitted = no TTL (internal, idempotent consumers such as audit: late is better than lost).
  maxAgeMs?: number;
}
export interface DeferRoute {
  kind: "defer";
}
export type Route = DeliverRoute | DeferRoute;

const DEFER: DeferRoute = { kind: "defer" };

// User-facing TTLs (see DeliverRoute.maxAgeMs). A notification (inbox + push + task email)
// older than a day is noise; an auto-reply to mail received hours ago is worse than none.
export const NOTIFICATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const MAIL_AUTOMATION_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const ROLE_MEMBERSHIP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Per-delivery timeout. A hung consumer must not pin the alarm invocation for minutes
// (the 2026-09 stall saw ~3min alarm invocations); a timeout throws -> normal retry/backoff.
export const DELIVER_TIMEOUT_MS = 15 * 1000;

// Topic -> destination. Verified topic strings:
//   audit.record            = AUDIT_TOPIC (publishAudit channel, all services)
//   evt.<consumer>          = eventTopic(consumer) from @dub/events CONSUMER_QUEUE_BINDINGS
//   deploy.job              = TOPIC_DEPLOY_JOB (deploy-service/src/outbox.ts)
// Only topics whose consumer exposes a live POST /internal/{audit,events}-async landing
// route DELIVER; everything else DEFERS (durable, never acked).
export const ROUTES: Readonly<Record<string, Route>> = {
  // audit fan-out -> audit-log async ingest (AuditRecordEnvelopeV1, forwarded verbatim).
  "audit.record": { kind: "deliver", binding: "SVC_AUDIT_LOG", path: AUDIT_ASYNC_PATH },

  // domain events -> the consumer's /internal/events-async landing route (DubEventEnvelope,
  // forwarded verbatim). LIVE consumers only (route grepped-confirmed present):
  // notification now exposes /internal/events-async, so evt.notification (chat @mention,
  // notification.requested, public inquiry, mail.*, ops alerts, ...) is DELIVERED and
  // becomes inbox notifications instead of sitting pending forever on the free tier.
  // Delivered at SERVICE_BINDING_ORIGIN: notification (and gantt) enable workers.dev and
  // gate their header-trusting HTTP API to service-binding callers (host "svc").
  "evt.notification": {
    kind: "deliver",
    binding: "SVC_NOTIFICATION",
    path: EVENTS_ASYNC_PATH,
    maxAgeMs: NOTIFICATION_MAX_AGE_MS,
  },
  "evt.task": { kind: "deliver", binding: "SVC_TASK", path: EVENTS_ASYNC_PATH },
  "evt.gantt": { kind: "deliver", binding: "SVC_GANTT", path: EVENTS_ASYNC_PATH },
  "evt.file-meta": { kind: "deliver", binding: "SVC_FILE_META", path: EVENTS_ASYNC_PATH },
  "evt.github-sync": { kind: "deliver", binding: "SVC_GITHUB_SYNC", path: EVENTS_ASYNC_PATH },
  "evt.mobile-bff": { kind: "deliver", binding: "SVC_MOBILE_BFF", path: EVENTS_ASYNC_PATH },
  // 改善#5: mail-automation now exposes /internal/events-async, so mail.message.received
  // is DELIVERED (auto-reply fires) instead of sitting pending forever on the free tier.
  "evt.mail-automation": {
    kind: "deliver",
    binding: "SVC_MAIL_AUTOMATION",
    path: EVENTS_ASYNC_PATH,
    maxAgeMs: MAIL_AUTOMATION_MAX_AGE_MS,
  },

  // #850: identity.user.activated -> chat-service creates the member's times channel in Dub chat.
  "evt.chat": { kind: "deliver", binding: "SVC_CHAT", path: EVENTS_ASYNC_PATH },

  // #908: a role membership notice whose synchronous follow failed (identity-roster) ->
  // drive-share-service re-reads the roster and reconciles Drive共有 / ミーティング招待. Idempotent;
  // answers 503 while a retry can still finish it. Retired after a day (the hourly sync has caught up).
  [identity.ROLE_MEMBERSHIP_TOPIC]: {
    kind: "deliver",
    binding: "SVC_DRIVE_SHARE",
    path: identity.ROLE_MEMBERSHIP_ASYNC_PATH,
    maxAgeMs: ROLE_MEMBERSHIP_MAX_AGE_MS,
  },

  // No live consumer route yet -> DEFER (durable/pending; follow-ups when routes land):
  "deploy.job": DEFER, // processed in-process inside deploy-service only; no HTTP route
};

/** Resolve a topic to its route. DEFAULT = DEFER (never ack an unknown topic). */
export function routeFor(topic: string): Route {
  return ROUTES[topic] ?? DEFER;
}

/**
 * DrainOptions.expire for the shared outbox: retire a row whose route has a maxAgeMs and
 * whose created_at is older than it. Rows with an unparseable created_at are not expired.
 */
export function expireStale(row: Pick<OutboxRow, "topic" | "created_at">, now: number): string | null {
  const route = routeFor(row.topic);
  if (route.kind !== "deliver" || route.maxAgeMs === undefined) return null;
  const created = Date.parse(row.created_at);
  if (!Number.isFinite(created)) return null;
  const age = now - created;
  return age > route.maxAgeMs ? `stale ${row.topic} (age ${Math.round(age / 60000)}min > ${route.maxAgeMs / 60000}min)` : null;
}

/**
 * The single delivery callback @dub/freeq's drain calls for every claimed row, across all
 * four bound outbox D1s. Deliver -> POST verbatim; defer / missing binding -> throw
 * OutboxDeferral (row stays pending). This is the mis-ack fix: nothing here ever silently
 * returns for a topic it does not own, so a foreign row is never marked done.
 */
export function makeDeliver(env: Env): Deliver {
  return async ({ topic, payload }) => {
    const route = routeFor(topic);
    if (route.kind === "defer") throw new OutboxDeferral(topic);

    const svc = env[route.binding] as Fetcher | undefined;
    if (!svc) throw new OutboxDeferral(topic); // binding absent at runtime: defer, don't crash

    const res = await svc.fetch(SERVICE_BINDING_ORIGIN + route.path, {
      method: "POST",
      headers: { "content-type": "application/json", [HDR_INTERNAL]: INTERNAL_HEADER_VALUE },
      body: JSON.stringify(payload), // payload IS the envelope the producer built; verbatim
      signal: AbortSignal.timeout(DELIVER_TIMEOUT_MS),
    });
    if (!res.ok) {
      const code = await errorCodeOf(res);
      throw new Error(
        `freeq-drain: ${topic} -> ${route.binding}${route.path} returned ${res.status}${code ? ` (${code})` : ""}`,
      );
    }
  };
}

const ERROR_CODE_SHAPE = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * The `error.code` of a failed delivery's response body, for last_error (T-1688). Only the code:
 * never `message` or `details`, which can carry ids and are free text, and last_error is stored
 * in the shared outbox for 30 days. Anything that is not a short code-shaped string is dropped,
 * and a body that is not the standard `{ error: { code } }` JSON yields null (status only).
 */
export async function errorCodeOf(res: Response): Promise<string | null> {
  try {
    const body = (await res.clone().json()) as { error?: { code?: unknown } } | null;
    const code = body?.error?.code;
    return typeof code === "string" && ERROR_CODE_SHAPE.test(code) ? code : null;
  } catch {
    return null;
  }
}
