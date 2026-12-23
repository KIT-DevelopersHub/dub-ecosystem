// Routing table (config-driven, frozen semantics). External paths are all under
// API_PREFIX; strip semantics are fixed to "remove API_PREFIX only" (not configurable).
// Internal-only sub-paths are 404'd here (double-defense: receiver also checks x-dub-internal).
import { common } from "@dub/types";

export type RouteAuth = "public" | "required";

export interface GatewayRoute {
  /** first path segment after API_PREFIX, e.g. "tasks" */
  segment: string;
  /** target Service Binding name (infra registry owns the union) */
  binding: string;
  auth: RouteAuth;
  /** post-strip internal paths that must 404 externally. Entries ending in "/" are prefix matches. */
  internalOnlyPaths?: string[];
  /**
   * Sub-trees of this segment owned by another Worker: `path` itself and everything under
   * `path + "/"` go to `binding` (never a bare prefix: "/lp/tickets" does not match "/lp/ticketsfoo").
   * auth, internalOnlyPaths and the body cap still come from this route.
   */
  subRoutes?: { path: string; binding: string }[];
  /** override request body cap for this route (bytes) */
  maxBodyBytes?: number;
  /**
   * Forward the caller's raw credential (`cookie` / `authorization`) to the binding.
   * Default (absent) = strip them: "the token stays at the edge" so a downstream
   * service can never replay a user's session. Opt in ONLY for a service that is
   * itself the token authority (auth-service). `host` and all `x-dub-*` stay
   * stripped regardless, and the gateway still never sets x-dub-internal.
   */
  forwardCredentials?: boolean;
}

export const API_PREFIX = common.API_PREFIX; // "/api/v1"

// Paths the gateway handles itself (never proxied). Registered before the catch-all.
export const GATEWAY_OWNED_SEGMENTS = new Set(["me", "bff", "public", "admin"]);

export const ROUTES: readonly GatewayRoute[] = [
  // auth-service IS the session-token authority, so it is the one binding that must
  // receive the caller's raw credential: POST /auth/refresh rotates the token and
  // POST /auth/logout revokes it server-side, and the SPA carries it only in the
  // dub_session cookie (docs/api-contracts/auth.md). Stripping it here made both
  // endpoints see an empty token -> refresh 401'd hourly and logout was a silent
  // no-op that left the session live in KV. Its internal surface (/verify,
  // /internal/*, /mobile/exchange) is unreachable externally: the gateway only ever
  // forwards paths under /auth/, and those handlers also require x-dub-internal.
  { segment: "auth", binding: "SVC_AUTH", auth: "public", forwardCredentials: true },
  {
    segment: "identity",
    binding: "SVC_IDENTITY",
    auth: "required",
    internalOnlyPaths: ["/identity/users/provision", "/identity/authz/check", "/identity/internal/"],
  },
  { segment: "events", binding: "SVC_EVENT", auth: "required" },
  { segment: "actions", binding: "SVC_EVENT", auth: "required" },
  // Header AI panel (T-1020): POST /ai/ask. Served by event-service, which owns the Mac mini relay.
  { segment: "ai", binding: "SVC_EVENT", auth: "required" },
  { segment: "tasks", binding: "SVC_TASK", auth: "required" },
  { segment: "gantt", binding: "SVC_GANTT", auth: "required" },
  {
    segment: "notifications",
    binding: "SVC_NOTIFICATION",
    auth: "required",
    internalOnlyPaths: ["/notifications/notify", "/notifications/internal/"],
  },
  // In-app feedback/contact widget -> notification-service (same binding as the inbox).
  // POST /feedback (any authed user submits) + GET /feedback & PATCH /feedback/:id/read
  // (admin-only, enforced in-service via notif:admin). Kept on its own top-level segment
  // so the frontend path stays simple (/api/v1/feedback).
  { segment: "feedback", binding: "SVC_NOTIFICATION", auth: "required" },
  { segment: "files", binding: "SVC_FILE_META", auth: "required" }, // body cap resolved from env at runtime
  // Google Drive read/write proxy. The three operational routes are internal-only in
  // drive-proxy (`requireInternal`): GET /drive/health/quota (quota probe) and the
  // POST /drive/watch pair (change-notification channel lifecycle, driven by a scheduled
  // Worker). They were reachable at the edge with nothing but that single in-service guard
  // between them and the internet — one regression in proxy.ts's x-dub-* stripping and they
  // would have been open (inventory a-5). Now they 404 here as well, matching how
  // identity / notifications / mail / audit / members already double-defend their internal
  // trees. "/drive/watch" (no trailing slash) covers both the bare path and
  // /drive/watch/:channelId/stop; "/drive/health/" is a prefix so future /drive/health/*
  // probes are covered too. No external drive route lives under either.
  {
    segment: "drive",
    binding: "SVC_DRIVE_PROXY",
    auth: "required",
    internalOnlyPaths: ["/drive/health/", "/drive/watch"],
  },
  // Hackit Drive sharing manager (fe2 driveshare feature). Manages Google Drive
  // permissions for the shared Gmail via drive-share-service (drive:read / drive:write).
  { segment: "driveshare", binding: "SVC_DRIVE_SHARE", auth: "required" },
  // カレンダー > ミーティング: meetings on the shared Google account connected in Drive共有 > 設定
  // (same Worker; calendar:meetings_view / calendar:meetings_edit).
  { segment: "meetings", binding: "SVC_DRIVE_SHARE", auth: "required" },
  { segment: "chat", binding: "SVC_CHAT", auth: "required" }, // HTTP only; WS upgrade is rejected
  {
    // User-facing mail: inbox reads (/mail/messages, /mail/threads) + compose
    // (/mail/outbox) reach mail-gateway with the session's x-dub-user-id, which it
    // authorizes (mail:read / mail:send). The raw system send (/mail/send) and any
    // /mail/internal/* stay internal-only → 404 externally (open-relay guard).
    segment: "mail",
    binding: "SVC_MAIL_GATEWAY",
    auth: "required",
    internalOnlyPaths: ["/mail/send", "/mail/internal/"],
  },
  { segment: "deploy", binding: "SVC_DEPLOY", auth: "required" },
  { segment: "github", binding: "SVC_GITHUB_SYNC", auth: "required" },
  // All of audit-log's write surface is internal-only: /internal/log (sync fail-close)
  // and /internal/audit-async (the free-tier outbox drain landing). Prefix-match the
  // whole /audit/internal/ tree (like identity/notifications/mail) so every current and
  // future internal write route 404s at the edge — double-defense over the receiver's
  // own x-dub-internal guard. (The drain itself uses the SVC_AUDIT binding, not the gateway.)
  { segment: "audit", binding: "SVC_AUDIT_LOG", auth: "required", internalOnlyPaths: ["/audit/internal/"] },
  { segment: "webhooks", binding: "SVC_WEBHOOK_INGEST", auth: "required" },
  // Free-tier usage / billing-guard dashboard read. Only GET /usage/summary is served by
  // usage-meter; the collector's /internal/* routes are not routable here (first segment
  // "internal" has no route -> 404). auth=required forwards x-dub-user-id; usage-meter
  // re-checks authentication (any signed-in user may view — the numbers are safe to show).
  { segment: "usage", binding: "SVC_USAGE_METER", auth: "required" },
  // 運営メンバー管理 (member-service): teams + people CRUD + /members/overview. auth=required
  // forwards x-dub-user-id; member-service re-checks identity:read (read) / identity:admin
  // (write). /members/internal/* (the public 参加届 landing) is service-to-service only —
  // 404 it at the edge (double-defense over member-service's own x-dub-internal guard);
  // the public path reaches it via the gateway-owned POST /public/participation.
  { segment: "members", binding: "SVC_MEMBER", auth: "required", internalOnlyPaths: ["/members/internal/"] },
  // Commander relay: POST /commander/relay/ticket (60s ws-ticket) + GET /commander/relay/status.
  // auth=required forwards x-dub-user-id; commander-relay's policy gate demands
  // app:commander:edit/view. The WebSocket itself is DO-direct (never through the gateway).
  { segment: "commander", binding: "SVC_COMMANDER_RELAY", auth: "required" },
  // LP管理 (lp-analytics): 流入URL の発行と訪問ログの集計。lp-analytics re-checks the LP管理
  // policy (app:lp:view / app:lp:edit). /lp/internal/* (the beacon landing) is s2s only —
  // the public path reaches it via the gateway-owned POST /public/lp-visits.
  // /lp/tickets* (チケット販売) lives in lp-tickets with its own D1; lp-tickets re-checks the same policy.
  {
    segment: "lp",
    binding: "SVC_LP_ANALYTICS",
    auth: "required",
    internalOnlyPaths: ["/lp/internal/"],
    subRoutes: [{ path: "/lp/tickets", binding: "SVC_LP_TICKETS" }],
  },
  // SNS投稿 (sns-service): インスタのストーリー。sns-service re-checks app:sns:view / app:sns:edit + sns:post.
  // /sns/internal/* (Meta が取りに来る画像) は s2s だけ。公開の道は gateway の GET /public/sns-media/:postId。
  { segment: "sns", binding: "SVC_SNS", auth: "required", internalOnlyPaths: ["/sns/internal/"] },
] as const;

const ROUTE_BY_SEGMENT = new Map<string, GatewayRoute>(ROUTES.map((r) => [r.segment, r]));

export function routeForSegment(segment: string): GatewayRoute | undefined {
  return ROUTE_BY_SEGMENT.get(segment);
}

/** The binding that serves a post-strip path: the matching sub-route, else the route's own. */
export function bindingForPath(route: GatewayRoute, internalPath: string): string {
  const sub = route.subRoutes?.find((r) => internalPath === r.path || internalPath.startsWith(r.path + "/"));
  return sub?.binding ?? route.binding;
}

/** Remove API_PREFIX only. "/api/v1/tasks/x" -> "/tasks/x". Returns null if not under prefix. */
export function stripApiPrefix(pathname: string): string | null {
  if (pathname === API_PREFIX) return "/";
  if (pathname.startsWith(API_PREFIX + "/")) return pathname.slice(API_PREFIX.length);
  return null;
}

/** First path segment of a post-strip internal path. "/tasks/x" -> "tasks". */
export function firstSegment(internalPath: string): string {
  const p = internalPath.replace(/^\/+/, "");
  const slash = p.indexOf("/");
  return slash === -1 ? p : p.slice(0, slash);
}

/** True when the post-strip path hits an internal-only rule (=> 404 externally). */
export function isInternalOnly(route: GatewayRoute, internalPath: string): boolean {
  if (!route.internalOnlyPaths) return false;
  return route.internalOnlyPaths.some((pat) =>
    pat.endsWith("/") ? internalPath.startsWith(pat) : internalPath === pat || internalPath.startsWith(pat + "/"),
  );
}
