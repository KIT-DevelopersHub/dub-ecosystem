// Worker entrypoint. Wires the runtime env (D1, Service Bindings, Queues, and the
// CHAT_ROOM Durable Object) into AppDeps and serves the Hono app; also routes the
// /ws upgrade straight to the channel's ChatRoom DO. A Cron Trigger drains the free-
// tier @dub/freeq outbox (replacement for the paid EVT_NOTIFICATION / AUDIT_QUEUE
// producers). The ChatRoom DO (RT hub) is preserved — SQLite-backed DOs run on the
// free plan. This file stays import-clean for `wrangler dev`.
import type { Fetcher, Queue, ExecutionContext } from "@cloudflare/workers-types";
import { createDbClient, newId, nowIso } from "@dub/db";
import { sharedAuthzGranter } from "@dub/policy-gate";
import { createServiceClient, type RequestContext } from "@dub/http";
import { isDubError } from "@dub/errors";
import { createEvent, publishEvent, publishAudit, type AuditRecordEnvelopeV1, type DubEventEnvelope } from "@dub/events";
import { common, type auditLog } from "@dub/types";
import { consoleSink, HDR_INTERNAL, INTERNAL_HEADER_VALUE } from "@dub/observability";
import { createApp } from "./app";
import { createD1ChatRepo } from "./d1-repo";
import { NoopRealtimePublisher, DoRealtimePublisher } from "./realtime";
import { AUDIT_TOPIC, buildPublisherEnv, outboxQueue } from "./outbox";
import { createUnfurler } from "./unfurl";
import { SlackImporter } from "./slack-import";
import { SlackChannelMap } from "./slack-channel-map";
import { rosterPageFetcher } from "./expected-members";
import { CustomEmojis } from "./custom-emoji";
import { Times, readTimesConfig } from "./times";
import { SlackBots } from "./slack-bots";
import { createSlackClient } from "@dub/slack-import";
import type { Env } from "./env";
import type { AppDeps, EventPublisher, AuditSink, EventClient, FileClient, MemberClient, RealtimePublisher } from "./types";

export type { Env } from "./env";

const DEFAULT_DO_URL_BASE = "wss://chat-rt.developershub.jp/ws/:id";
// Dev-only fallback secret; production sets WS_TICKET_SECRET via wrangler secret.
const DEV_WS_SECRET = "dev-insecure-ws-ticket-secret";

// Immediate direct delivery of a notification-bound envelope. The durable freeq outbox
// INSERT is the delivery guarantee; this is a best-effort SIDE-CHANNEL that lets a chat
// @mention / DM reach the recipient's inbox in ~1s instead of waiting for the next
// freeq-drain alarm tick. It POSTs the SAME envelope the outbox stored to notification's
// free-tier landing route (POST /internal/events-async) over the SVC_NOTIFICATION service
// binding, marked internal (x-dub-internal). Idempotent: notification dedups on
// envelope.id, so the later drain redelivery is a no-op. Wrapped in ctx.waitUntil so it
// runs to completion after the response without blocking the caller; any failure is
// swallowed (the outbox+drain fallback still delivers). Absent SVC_NOTIFICATION / ctx ->
// undefined -> pure outbox behaviour (unchanged, e.g. in tests).
function makeImmediateNotify(env: Env, ctx?: ExecutionContext): ((envelope: DubEventEnvelope) => void) | undefined {
  const svc = env.SVC_NOTIFICATION;
  if (!svc || !ctx) return undefined;
  return (envelope: DubEventEnvelope) => {
    ctx.waitUntil(
      (async () => {
        try {
          // Host MUST be "svc": notification enables workers.dev for its realtime WS and
          // therefore gates its header-trusting HTTP API to service-binding callers
          // (host "svc"); a non-svc host would be rejected as a spoofable public request.
          await svc.fetch("https://svc/internal/events-async", {
            method: "POST",
            headers: { "content-type": "application/json", [HDR_INTERNAL]: INTERNAL_HEADER_VALUE },
            body: JSON.stringify(envelope),
          });
        } catch (err) {
          consoleSink({
            level: "warn",
            message: "immediate notification delivery failed (outbox drain will retry)",
            service: "chat-service",
            fields: { eventId: envelope.id, name: envelope.name, err: String(err) },
          });
        }
      })(),
    );
  };
}

function buildPublisher(env: Env, ctx?: ExecutionContext): EventPublisher {
  // Prefer real (paid) Queue bindings when present; otherwise fan out into the
  // free-tier @dub/freeq D1 outbox so no subscriber's event is dropped. The
  // notification consumer additionally gets an immediate direct delivery (see
  // makeImmediateNotify) so DM/@mention latency is ~1s, not up to a drain interval.
  const pubEnv = buildPublisherEnv(
    env.DB,
    env as unknown as Partial<Record<string, Queue<DubEventEnvelope>>>,
    makeImmediateNotify(env, ctx),
  );
  return {
    async publish(name, payload, ctx) {
      const envelope = createEvent(name, payload, ctx);
      await publishEvent(pubEnv, envelope);
    },
  };
}

function buildAudit(env: Env): AuditSink {
  // Real AUDIT_QUEUE when present, else the freeq outbox — audit is now always
  // durably persisted (never silently dropped when the queue binding is absent).
  const auditQueue = (env.AUDIT_QUEUE ?? outboxQueue<AuditRecordEnvelopeV1>(env.DB, AUDIT_TOPIC)) as Queue<AuditRecordEnvelopeV1>;
  return {
    async record(input: auditLog.AuditRecordInput) {
      await publishAudit({ AUDIT_QUEUE: auditQueue }, input);
    },
  };
}

function buildEventClient(env: Env): EventClient {
  return {
    async eventExists(ctx, eventId) {
      if (!env.SVC_EVENT) return true; // cannot verify in local/preview -> allow
      const client = createServiceClient(env.SVC_EVENT, { service: "event-service", caller: "chat-service" });
      const rc: RequestContext = { requestId: ctx.requestId, ...(ctx.userId ? { userId: ctx.userId } : {}) };
      try {
        await client.get(rc, `/events/${encodeURIComponent(eventId)}`);
        return true;
      } catch (err) {
        if (isDubError(err) && err.status === 404) return false;
        throw err;
      }
    },
  };
}

function buildFileClient(env: Env): FileClient {
  return {
    async registerLinks(ctx, messageId, fileIds) {
      if (!env.SVC_FILE_META || fileIds.length === 0) return;
      const client = createServiceClient(env.SVC_FILE_META, { service: "file-meta-service", caller: "chat-service" });
      const rc: RequestContext = { requestId: ctx.requestId, ...(ctx.userId ? { userId: ctx.userId } : {}) };
      // Best-effort in P0: a link-registration failure must not drop the message
      // (§8#3 remains open). file_meta_links is file-meta's source of truth.
      for (const fileId of fileIds) {
        try {
          await client.post(rc, `/meta/${encodeURIComponent(fileId)}/links`, { entityType: "chat_message", entityId: messageId });
        } catch (err) {
          consoleSink({ level: "warn", message: "file link registration failed", service: "chat-service", fields: { fileId, messageId, err: String(err) } });
        }
      }
    },
  };
}

function buildMemberClient(env: Env): MemberClient {
  return {
    async teamMemberUserIds(ctx, teamIds) {
      if (teamIds.length === 0) return [];
      if (!env.SVC_MEMBER) {
        // Loud on purpose: without the binding a team mention posts and renders but
        // silently notifies nobody — that must show up in logs, not just in confusion.
        consoleSink({ level: "warn", message: "SVC_MEMBER not bound — team mention notifies nobody", service: "chat-service", fields: { teamIds: teamIds.join(",") } });
        return [];
      }
      const client = createServiceClient(env.SVC_MEMBER, { service: "member-service", caller: "chat-service" });
      const rc: RequestContext = { requestId: ctx.requestId, ...(ctx.userId ? { userId: ctx.userId } : {}) };
      try {
        // internal-only route (x-dub-internal is added by createServiceClient): the
        // roster lookup is for notification fan-out, not an end-user roster read.
        // Tight timeout / no retry: this sits in the POST path, so a slow roster must
        // cost the sender a moment, not a hung send (it degrades to "no fan-out").
        const res = await client.get<{ userIds?: string[] }>(rc, "/members/internal/team-members", {
          query: { teamIds: teamIds.join(",") },
          timeoutMs: 1500,
          retry: false,
        });
        return res?.userIds ?? [];
      } catch (err) {
        // Best-effort: a roster hiccup must never fail the post. The team mention is
        // still stored and rendered; only the extra notifications are lost.
        consoleSink({ level: "warn", message: "team mention expansion failed", service: "chat-service", fields: { teamIds: teamIds.join(","), err: String(err) } });
        return [];
      }
    },
  };
}

function buildRealtime(env: Env): RealtimePublisher {
  // Real DO fanout when the CHAT_ROOM namespace is bound; Noop otherwise so the
  // HTTP master runs unchanged in local/preview without a DO.
  return env.CHAT_ROOM ? new DoRealtimePublisher(env.CHAT_ROOM) : new NoopRealtimePublisher();
}

export function buildDeps(env: Env, requestId?: string, ctx?: ExecutionContext): AppDeps {
  const db = createDbClient(env.DB, {
    namespace: "chat",
    ...(requestId ? { requestId } : {}),
    logger: (e) => consoleSink({ level: "debug", message: "db", service: "chat-service", fields: { sql: e.sql, ms: e.durationMs } }),
  });
  // The service's one permission source, used by policyGate for POLICY_TABLE and reused by
  // ChatService for its `chat:moderate` moderator tier. `sharedAuthzGranter` (not
  // `createAuthzGranter`): deps are rebuilt per request, so the ADR 0004 decision cache only
  // pays off if it is memoized per Env and outlives the request. `chat:moderate` is a
  // dangerous key and is therefore always re-asked rather than served from that cache.
  const authz = sharedAuthzGranter(env, env.SVC_IDENTITY, {
    caller: "chat-service",
    ...(requestId ? { requestId } : {}),
  });
  return {
    repo: createD1ChatRepo(db),
    authz,
    publisher: buildPublisher(env, ctx),
    audit: buildAudit(env),
    realtime: buildRealtime(env),
    eventClient: buildEventClient(env),
    fileClient: buildFileClient(env),
    memberClient: buildMemberClient(env),
    orgId: env.DUB_DEFAULT_ORG_ID ?? common.DUB_DEFAULT_ORG_ID,
    wsTicketSecret: env.WS_TICKET_SECRET ?? DEV_WS_SECRET,
    doUrlBase: env.CHAT_RT_DO_URL_BASE ?? DEFAULT_DO_URL_BASE,
    now: nowIso,
    newChannelId: () => newId("chan"),
    newMessageId: () => newId("msg"),
    newSectionId: () => newId("csec"),
    // Link previews: outbound fetch from the Worker (SSRF-guarded in unfurl.ts).
    unfurler: createUnfurler({ fetchImpl: fetch.bind(globalThis) }),
    // Slack channel import: raw D1 (multi-namespace literal batches), the LMB bot token as a
    // Worker secret, attachments to R2. maxRetries 0: a 429 parks the job, never sleeps.
    slackImport: new SlackImporter({
      db: env.DB,
      slack: env.SLACK_BOT_TOKEN ? createSlackClient({ token: env.SLACK_BOT_TOKEN, maxRetries: 0 }) : null,
      bucket: env.ATTACHMENTS ?? null,
      orgId: env.DUB_DEFAULT_ORG_ID ?? common.DUB_DEFAULT_ORG_ID,
      now: nowIso,
      newJobId: () => newId("csij"),
      newLeaseToken: () => newId("lease"),
    }),
    // Custom emoji: same LMB token (emoji:read scope) and the same R2 bucket (custom-emoji/).
    customEmoji: new CustomEmojis({
      db: env.DB,
      slack: env.SLACK_BOT_TOKEN ? createSlackClient({ token: env.SLACK_BOT_TOKEN, maxRetries: 0 }) : null,
      bucket: env.ATTACHMENTS ?? null,
      now: nowIso,
    }),
    // Slack bot アプリ: same LMB token (chat:write). Event title for {イベント名} via SVC_EVENT.
    slackBots: new SlackBots({
      db: env.DB,
      slack: env.SLACK_BOT_TOKEN ? createSlackClient({ token: env.SLACK_BOT_TOKEN, maxRetries: 0 }) : null,
      orgId: env.DUB_DEFAULT_ORG_ID ?? common.DUB_DEFAULT_ORG_ID,
      now: nowIso,
      newId: () => newId("sbot"),
      eventTitle: async (eventId, reqId, userId) => {
        if (!env.SVC_EVENT) return null;
        const client = createServiceClient(env.SVC_EVENT, { service: "event-service", caller: "chat-service" });
        try {
          const ev = await client.get<{ title?: string }>({ requestId: reqId, userId }, `/events/${encodeURIComponent(eventId)}`);
          return ev?.title ?? null;
        } catch {
          return null;
        }
      },
    }),
    // T-1167: 対応表・ロール結び (D1 だけ)。
    slackChannelMap: new SlackChannelMap({
      db: env.DB,
      orgId: env.DUB_DEFAULT_ORG_ID ?? common.DUB_DEFAULT_ORG_ID,
      now: nowIso,
      newId: () => newId("csmap"),
    }),
    // T-1167 PR3: 期待メンバー (identity-roster の /internal/users を読むだけ)。
    rosterPage: (rc) => rosterPageFetcher(env.SVC_IDENTITY, rc),
    // times channels in chat (#850): raw D1 for the roster / record reads; channels are
    // created through ChatService (createApp passes it in).
    times: new Times({
      db: env.DB,
      orgId: env.DUB_DEFAULT_ORG_ID ?? common.DUB_DEFAULT_ORG_ID,
      config: readTimesConfig(env),
      now: nowIso,
    }),
  };
}

// WS is gateway-bypassing / DO-direct: the ws-ticket `doUrl` points at `/ws/:id`.
// Here (co-hosted P0 entry) we route the upgrade straight to the channel's ChatRoom
// DO, which is the sole verifier (ticket + Origin). Production may split this into a
// dedicated `chat-rt` Worker via a cross-script CHAT_ROOM binding — the DO class and
// contract are unchanged.
function routeWebSocket(request: Request, env: Env, url: URL): Response {
  if (!env.CHAT_ROOM) return new Response("realtime unavailable", { status: 503 });
  const match = url.pathname.match(/^\/ws\/([^/]+)$/);
  if (!match) return new Response("not found", { status: 404 });
  const channelId = decodeURIComponent(match[1]!);
  const stub = env.CHAT_ROOM.getByName(channelId);
  return stub.fetch(request as unknown as Request) as unknown as Response;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // Realtime is DO-direct: browsers open wss://<worker>/ws/:id straight to the DO
    // (HMAC ticket + Origin verified there — no header trust). This needs the worker's
    // workers.dev subdomain enabled, i.e. reachable from the public internet.
    if (url.pathname.startsWith("/ws/") && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      return routeWebSocket(request, env, url);
    }
    // …but the HTTP API trusts `x-dub-user-id`, which the api-gateway sets AFTER
    // verifying the session. That trust is only safe over the private service binding.
    // Service-binding calls arrive with host "svc" (api-gateway forwardRequest +
    // @dub/http createServiceClient both use `https://svc/…`); a public workers.dev
    // request carries the real subdomain host, which cannot be forged to "svc". So gate
    // the header-trusting API to service-binding callers only — otherwise enabling the
    // subdomain for /ws would let anyone spoof x-dub-user-id. /health stays public for
    // uptime probes; /ws already handled above.
    const viaServiceBinding = url.hostname === "svc";
    if (!viaServiceBinding && url.pathname !== "/health" && !url.pathname.startsWith("/ws/")) {
      return new Response("not found", { status: 404 });
    }
    const requestId = request.headers.get("x-dub-request-id") ?? undefined;
    // Pass ctx so the publisher's immediate direct notification delivery can run in
    // ctx.waitUntil (best-effort side-channel; the freeq outbox+drain is the fallback).
    const app = createApp(buildDeps(env, requestId, ctx));
    return app.fetch(request as unknown as Request) as unknown as Response;
  },

  // NOTE: no scheduled() drain here. The freeq outbox is drained centrally by the
  // standalone freeq-drain worker (single aggregated cron). src/drain.ts is retained as
  // the topic->destination contract source for freeq-drain's routing map.
};

export { ChatRoom } from "./chat-room-do";
export { createApp } from "./app";
export { ChatService } from "./service";
export { createD1ChatRepo } from "./d1-repo";
export { InMemoryChatRepo } from "./memory-repo";
export { NoopRealtimePublisher, DoRealtimePublisher } from "./realtime";
export { CHAT_SCHEMA_MIGRATION, CHAT_PINS_MIGRATION, CHAT_SETTINGS_MIGRATION, CHAT_SECTIONS_MIGRATION, CHAT_SLACK_IMPORT_MIGRATION, CHAT_CUSTOM_EMOJI_MIGRATION, CHAT_SHARED_SECTIONS_MIGRATION, CHAT_TIMES_MIGRATION } from "./schema";
export { signWsTicket, verifyWsTicket, ticketExpiryMs } from "./wsticket";
export type { AppDeps } from "./types";
