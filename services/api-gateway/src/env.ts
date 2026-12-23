// Worker bindings (c.env). Service Bindings are Fetchers; EVT_NOTIFICATION is the
// single Queue producer (public.inquiry.received). Secrets/vars are plain strings.
import type { Fetcher, Queue, KVNamespace } from "@cloudflare/workers-types";
import type { DubEventEnvelope } from "@dub/events";

export interface GatewayEnv {
  // ---- Service Bindings (routing targets + BFF/me composition) ----
  SVC_AUTH: Fetcher;
  SVC_IDENTITY: Fetcher;
  SVC_EVENT: Fetcher;
  SVC_TASK: Fetcher;
  SVC_GANTT: Fetcher;
  SVC_NOTIFICATION: Fetcher;
  SVC_FILE_META: Fetcher;
  SVC_DRIVE_PROXY: Fetcher;
  // drive-share-service (Hackit Drive sharing manager). Optional so existing test
  // env builders (which don't set it) still satisfy the interface; the real gateway
  // binds it in wrangler. A missing binding → upstreamUnavailable on /driveshare only.
  SVC_DRIVE_SHARE?: Fetcher;
  SVC_CHAT: Fetcher;
  SVC_MAIL_GATEWAY: Fetcher;
  SVC_DEPLOY: Fetcher;
  SVC_GITHUB_SYNC: Fetcher;
  SVC_AUDIT_LOG: Fetcher;
  SVC_WEBHOOK_INGEST: Fetcher;
  SVC_USAGE_METER: Fetcher;
  SVC_MEMBER: Fetcher;
  // commander-relay (ticket/status for the /commander WebSocket relay). Optional so existing
  // test env builders still satisfy the interface; missing -> upstreamUnavailable on /commander.
  SVC_COMMANDER_RELAY?: Fetcher;
  SVC_LP_ANALYTICS: Fetcher; // lp-analytics (LP管理: 流入URL + LP 訪問ログ)
  SVC_LP_TICKETS: Fetcher; // lp-tickets (LP チケット販売: /lp/tickets*)
  SVC_SNS: Fetcher; // sns-service (SNS投稿: /sns/* と公開の /public/sns-media)

  // ---- Queue producer (the one publish exception) ----
  EVT_NOTIFICATION?: Queue<DubEventEnvelope>;

  // ---- Shared rate-limit state (optional; infra-provisioned) ----
  // When bound, the gateway uses a cross-isolate KV fixed-window limiter instead of
  // the per-isolate in-memory fallback — real limiting without a contract change (§7).
  RATE_LIMIT_KV?: KVNamespace;

  // ---- vars / secrets ----
  GATEWAY_VERSION?: string;
  ALLOWED_ORIGINS?: string;
  DEFAULT_MAX_BODY_BYTES?: string;
  FILES_MAX_BODY_BYTES?: string;
  MAIL_MAX_BODY_BYTES?: string;
  SNS_MAX_BODY_BYTES?: string;
  TURNSTILE_SECRET?: string;
  // Origins whose LP pageview beacons are recorded (comma-separated). Default = the
  // production conference LP (handlers/public-lp-visit.ts DEFAULT_LP_ORIGINS).
  LP_BEACON_ORIGINS?: string;
  // Login URL written into the account-issue mail (handlers/account-mail.ts). Default
  // = @dub/types common.PUBLIC_APP_BASE_URL (app.developershub.jp has no DNS yet).
  APP_BASE_URL?: string;
  // Rate-limit policy tuning (all optional). Env-tunable without a contract change —
  // clients depend only on the wire signals (§7). Defaults: rate-limit.ts
  // DEFAULT_RATE_LIMIT_POLICY (600 / 300 / 6000 per 60_000 ms).
  RATE_LIMIT_USER_MAX?: string; // per session credential
  RATE_LIMIT_IP_MAX?: string; // per IP, requests WITHOUT a credential
  RATE_LIMIT_IP_CEILING?: string; // per IP, all credentialed requests combined
  RATE_LIMIT_MAX?: string; // legacy alias of RATE_LIMIT_IP_MAX (used when that is unset)
  RATE_LIMIT_WINDOW_MS?: string;
}

/** Look up a Service Binding by its canonical name; undefined if not bound. */
export function bindingByName(env: GatewayEnv, name: string): Fetcher | undefined {
  return (env as unknown as Record<string, Fetcher | undefined>)[name];
}
