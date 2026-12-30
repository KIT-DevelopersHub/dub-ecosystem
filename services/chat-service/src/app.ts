// Hono app — a thin HTTP adapter over ChatService. Routing matches the gateway
// mount: api-gateway strips ONLY API_PREFIX (/api/v1) and PRESERVES the segment, so
// /api/v1/chat/* reaches this Worker as /chat/* — the user-facing routes therefore live
// under /chat (mirrors identity-roster's /identity, member-service's /members). /health
// and the internal service-binding surface (/internal/system-messages) stay at bare paths
// (addressed directly by callers, NOT through the gateway). WS is NOT served here
// (DO-direct, gateway-bypassing); clients use the doUrl from GET /chat/channels/:id/ws-ticket.
//
// AUTHZ — the PERMISSION-KEY half lives in src/policy-table.ts and nowhere else: `policyGate`
// is mounted once below and every route in this file is listed there (a route that is not is
// denied, and test/policy-table.test.ts fails). It replaced the per-group
// `authz.requireAuth()` mounts, the two `authz.requirePermission(...)` route middlewares, and
// the hand-rolled "x-dub-internal or 404" guard on /internal/system-messages.
//
// What did NOT move, and must not: the CHANNEL-scoped half. `loadReadable` (private +
// non-member -> 404), `ensureCanWrite` (public auto-join / private 403), `isChannelAdmin`,
// author-only edit and author-or-moderator delete all stay in ChatService, because they need
// request data (which channel? is the caller a member of it?) that the gate deliberately
// cannot see. Dropping them would turn `app:chat:view` — a key an ordinary member holds —
// into read access to every private channel in the org. See src/policy-table.ts's header.
import { Hono } from "hono";
import type { Context } from "hono";
import { dubContext, DUB_HEADERS, type RequestContext } from "@dub/http";
import { policyGate, type PolicyGateVars } from "@dub/policy-gate";
import { dubErrorHandler, errors } from "@dub/errors";
import type {
  AppDeps,
  AddMemberRequest,
  CreateChannelRequest,
  CreateSectionRequest,
  PinToggleRequest,
  PostMessageRequest,
  PostSystemMessageRequest,
  ReactionToggleRequest,
  ReadStateUpdateRequest,
  SetChannelSectionRequest,
  UpdateChannelRequest,
  UpdateChannelVisibilityRequest,
  UpdateDeletionPolicyRequest,
  UpdateSectionRequest,
} from "./types";
import { ChatService, type ReqCtx } from "./service";
import { POLICY_TABLE } from "./policy-table";
import { validateUnfurlUrl, UNFURL_CACHE_TTL_SECONDS, type UnfurlResponse } from "./unfurl";
import type { SlackImporter } from "./slack-import";
import type { CustomEmojis } from "./custom-emoji";
import type { Times } from "./times";
import type { SlackBots } from "./slack-bots";
import type { SlackChannelMap } from "./slack-channel-map";
import { expectedMembers } from "./expected-members";
import { diffMembers } from "./slack-sync-diff";
import type { DubEventEnvelope } from "@dub/events";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getDubCtx(c: Context): RequestContext | undefined {
  return (c as any).get("dubCtx") as RequestContext | undefined;
}

// Request plumbing, NOT an authorization check: the correlation id plus the acting user.
// `policyGate` has already established the actor on every keyed route (and published it as
// `userId`) from the same trusted `x-dub-user-id` header read below, so the 401 here is
// belt-and-braces — it only really fires on the INTERNAL route, where a calling service may
// legitimately have propagated no user at all.
function reqCtx(c: Context): ReqCtx {
  const ctx = getDubCtx(c);
  const requestId = ctx?.requestId ?? c.req.header(DUB_HEADERS.requestId) ?? "";
  const userId = ctx?.userId ?? c.req.header(DUB_HEADERS.userId);
  if (!userId) throw errors.unauthenticated("x-dub-user-id absent");
  return { requestId, userId };
}

function qNum(v: string | undefined, field = "limit"): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw errors.validationFailed([{ field, reason: "invalid" }]);
  return n;
}

async function readJson<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw errors.validationFailed([{ field: "body", reason: "invalid_json" }]);
  }
}

type Vars = PolicyGateVars;

export function createApp(deps: AppDeps): Hono<{ Variables: Vars }> {
  const svc = new ChatService(deps);
  const app = new Hono<{ Variables: Vars }>();

  app.onError(dubErrorHandler({ service: "chat-service" }));
  // Pure x-dub-* header parsing — it makes no authorization decision — and it stays FIRST so
  // the gate's identity /authz/check subrequest carries this request's correlation id.
  app.use("*", dubContext({ allowGenerate: true }));

  // ---- THE authorization layer: mounted on every route, so it runs before every handler,
  // including the ones registered below it. A route absent from POLICY_TABLE is denied (403),
  // never served. Note the mount is `"*"` (wildcard) rather than a set of exact-path `use`
  // mounts like the requireAuth() group mounts it replaced: Hono records `use("/chat/search",
  // mw)` as `ALL /chat/search`, indistinguishable from a real endpoint, so an exact-path
  // `use` would show up in the coverage test as a route with no rule. Per-route middleware or
  // a wildcard mount — never an exact-path `use` — in a gated service. ----
  app.use("*", policyGate({ service: "chat-service", table: POLICY_TABLE, granted: deps.authz }));

  app.get("/health", (c) => c.json({ status: "ok", service: "chat-service" }));

  // ---- internal: INTERNAL in POLICY_TABLE (the x-dub-internal marker, which api-gateway
  // strips off every external request, so it cannot be forged). The gateway's own
  // internalOnlyPaths still answers 404 at the edge; the gate's refusal here is 403. ----
  app.post("/internal/system-messages", async (c) => {
    const ctx = getDubCtx(c);
    const requestId = ctx?.requestId ?? c.req.header(DUB_HEADERS.requestId) ?? "";
    const body = await readJson<PostSystemMessageRequest>(c);
    const created = await svc.postSystemMessage({ requestId }, body);
    return c.json(created, 201);
  });

  // freeq-drain -> chat domain events (evt.chat). identity.user.activated creates the member's
  // times channel in Dub chat (#850). 2xx = ack; a thrown 5xx = the drain retries with backoff.
  // A name that cannot be allocated (409) is acked and logged: retrying cannot fix it, and the
  // admin bulk action picks the member up later.
  app.post("/internal/events-async", async (c) => {
    const env = await readJson<DubEventEnvelope>(c);
    if (env?.name !== "identity.user.activated") return c.json({ ok: true, ignored: true });
    const times = deps.times;
    if (!times || !times.config.autoCreate) return c.json({ ok: true, skipped: "disabled" });
    const payload = env.payload as { userId?: unknown };
    if (typeof payload?.userId !== "string") return c.json({ ok: true, skipped: "invalid_payload" });
    const requestId = getDubCtx(c)?.requestId ?? env.requestId ?? env.id;
    try {
      const item = await times.ensureForUser(svc, requestId, payload.userId);
      return c.json({ ok: true, item });
    } catch (err) {
      const e = err as { status?: number; code?: string; message?: string };
      if (e.status === 409) {
        console.warn(JSON.stringify({ level: "warn", service: "chat-service", message: "times skipped", userId: payload.userId, code: e.code, err: e.message }));
        return c.json({ ok: true, skipped: e.code ?? "failed" });
      }
      throw err;
    }
  });

  // ---- link preview (OGP unfurl) ----
  // Key-gated by POLICY_TABLE (never an anonymous fetch proxy). The URL is validated fail-close
  // (http(s), public hosts only) BEFORE any outbound request; the resolver itself
  // re-validates every redirect hop. Results are cached 1 day (Cache API, keyed by
  // the normalized URL) so a channel re-rendering the same link does not refetch.
  app.get("/chat/unfurl", async (c) => {
    reqCtx(c); // 401 without a subject
    const target = validateUnfurlUrl(c.req.query("url") ?? "");
    if (!target) throw errors.validationFailed([{ field: "url", reason: "invalid_or_blocked" }]);
    const url = target.toString();
    const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    const cacheKey = new Request(`https://chat-service.internal/unfurl?url=${encodeURIComponent(url)}`);
    const hit = await cache?.match(cacheKey).catch(() => undefined);
    if (hit) return hit;
    const preview = deps.unfurler ? await deps.unfurler(url) : null;
    const body: UnfurlResponse = { url, preview };
    const res = c.json(body);
    // The Cache API refuses (413) to store a `private` response, which would silently
    // turn the 1-day cache into a no-op. OGP data is public and the key excludes the
    // user, so the stored copy is `public`; the client still gets `private`.
    res.headers.set("cache-control", `public, max-age=${UNFURL_CACHE_TTL_SECONDS}`);
    if (cache) await cache.put(cacheKey, res.clone()).catch(() => undefined);
    res.headers.set("cache-control", `private, max-age=${UNFURL_CACHE_TTL_SECONDS}`);
    return res;
  });

  // ---- channels ----
  app.get("/chat/channels", async (c) => {
    const q = c.req.query();
    return c.json(
      await svc.listChannels(reqCtx(c), {
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit !== undefined ? { limit: qNum(q.limit) } : {}),
        ...(q.eventId ? { eventId: q.eventId } : {}),
      }),
    );
  });

  app.post("/chat/channels", async (c) => {
    const body = await readJson<CreateChannelRequest>(c);
    return c.json(await svc.createChannel(reqCtx(c), body), 201);
  });

  app.get("/chat/channels/:id", async (c) => {
    return c.json(await svc.getChannel(reqCtx(c), c.req.param("id")));
  });

  app.patch("/chat/channels/:id", async (c) => {
    const body = await readJson<UpdateChannelRequest>(c);
    return c.json(await svc.updateChannel(reqCtx(c), c.req.param("id"), body));
  });

  app.delete("/chat/channels/:id", async (c) => {
    await svc.deleteChannel(reqCtx(c), c.req.param("id"));
    return c.body(null, 204);
  });

  app.put("/chat/channels/:id/visibility", async (c) => {
    const body = await readJson<UpdateChannelVisibilityRequest>(c);
    return c.json(await svc.updateChannelVisibility(reqCtx(c), c.req.param("id"), body));
  });

  app.put("/chat/channels/:id/section", async (c) => {
    const body = await readJson<SetChannelSectionRequest>(c);
    await svc.setChannelSection(reqCtx(c), c.req.param("id"), body);
    return c.body(null, 204);
  });

  // ---- org-wide sidebar sections (writes: chat:manage_sections, see POLICY_TABLE) ----
  app.get("/chat/sections", async (c) => {
    return c.json(await svc.listSections(reqCtx(c)));
  });

  app.post("/chat/sections", async (c) => {
    const body = await readJson<CreateSectionRequest>(c);
    return c.json(await svc.createSection(reqCtx(c), body), 201);
  });

  app.patch("/chat/sections/:id", async (c) => {
    const body = await readJson<UpdateSectionRequest>(c);
    return c.json(await svc.updateSection(reqCtx(c), c.req.param("id"), body));
  });

  app.delete("/chat/sections/:id", async (c) => {
    await svc.deleteSection(reqCtx(c), c.req.param("id"));
    return c.body(null, 204);
  });

  app.get("/chat/channels/:id/members", async (c) => {
    return c.json(await svc.listMembers(reqCtx(c), c.req.param("id")));
  });

  app.post("/chat/channels/:id/members", async (c) => {
    const body = await readJson<AddMemberRequest>(c);
    await svc.addMember(reqCtx(c), c.req.param("id"), body);
    return c.body(null, 204);
  });

  app.delete("/chat/channels/:id/members/:userId", async (c) => {
    await svc.removeMember(reqCtx(c), c.req.param("id"), c.req.param("userId"));
    return c.body(null, 204);
  });

  // ---- pins (Slack-parity) ----
  app.get("/chat/channels/:id/pins", async (c) => {
    return c.json(await svc.listPins(reqCtx(c), c.req.param("id")));
  });

  app.post("/chat/channels/:id/pins", async (c) => {
    const body = await readJson<PinToggleRequest>(c);
    return c.json(await svc.togglePin(reqCtx(c), c.req.param("id"), body.messageId));
  });

  app.post("/chat/channels/:id/read", async (c) => {
    const body = await readJson<ReadStateUpdateRequest>(c);
    // path id is authoritative for the channel scope
    return c.json(await svc.updateReadState(reqCtx(c), c.req.param("id"), { ...body, channelId: c.req.param("id") }));
  });

  app.get("/chat/channels/:id/ws-ticket", async (c) => {
    return c.json(await svc.issueWsTicket(reqCtx(c), c.req.param("id")));
  });

  // ---- search (Slack-parity workspace / channel search) ----
  app.get("/chat/search", async (c) => {
    const q = c.req.query();
    return c.json(
      await svc.search(reqCtx(c), {
        ...(q.q !== undefined ? { q: q.q } : {}),
        ...(q.channelId ? { channelId: q.channelId } : {}),
        ...(q.limit !== undefined ? { limit: qNum(q.limit) } : {}),
      }),
    );
  });

  // ---- messages ----
  app.get("/chat/messages", async (c) => {
    const q = c.req.query();
    const channelId = q.channelId;
    if (!channelId) throw errors.validationFailed([{ field: "channelId", reason: "required" }]);
    return c.json(
      await svc.listMessages(reqCtx(c), {
        channelId,
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit !== undefined ? { limit: qNum(q.limit) } : {}),
        ...(q.threadRootId ? { threadRootId: q.threadRootId } : {}),
        ...(q.afterMessageId ? { afterMessageId: q.afterMessageId } : {}),
      }),
    );
  });

  app.post("/chat/messages", async (c) => {
    const body = await readJson<PostMessageRequest>(c);
    return c.json(await svc.postMessage(reqCtx(c), body), 201);
  });

  app.patch("/chat/messages/:id", async (c) => {
    const body = await readJson<{ version?: number; body?: string }>(c);
    return c.json(await svc.editMessage(reqCtx(c), c.req.param("id"), body));
  });

  app.delete("/chat/messages/:id", async (c) => {
    // Returns { mode, message }: `hard` -> message null (row gone, client drops it);
    // `tombstone` -> the redacted message (client renders "削除されました").
    return c.json(await svc.deleteMessage(reqCtx(c), c.req.param("id")));
  });

  app.post("/chat/messages/:id/reactions", async (c) => {
    const body = await readJson<ReactionToggleRequest>(c);
    return c.json(await svc.toggleReaction(reqCtx(c), c.req.param("id"), body.emoji));
  });

  // ---- unread (caller-scoped; no userId param, design §2) ----
  app.get("/chat/unread", async (c) => {
    return c.json(await svc.unread(reqCtx(c)));
  });

  // ---- settings: message deletion policy (RBAC-configurable delete behaviour) ----
  // Reading needs チャット=閲覧 (the FE renders the policy section from it); writing needs
  // 編集 + chat:moderate (admin/maintainer). Both rules are in POLICY_TABLE, fail-close.
  app.get("/chat/settings/deletion-policy", async (c) => {
    return c.json(await svc.getDeletionPolicy(reqCtx(c)));
  });
  app.patch("/chat/settings/deletion-policy", async (c) => {
    const body = await readJson<UpdateDeletionPolicyRequest>(c);
    return c.json(await svc.updateDeletionPolicy(reqCtx(c), body));
  });

  // ---- Slack channel import (admin; resumable step job — see src/slack-import.ts) ----
  // Every route is gated in POLICY_TABLE by 編集 + chat:slack_import (admin only by default). The
  // browser drives the job: it POSTs …/step in a loop while the page is open, and a
  // reopened page resumes from the persisted cursor.
  const importer = (): SlackImporter => {
    if (!deps.slackImport) throw errors.preconditionFailed("slack_import_not_configured");
    return deps.slackImport;
  };
  app.get("/chat/slack-import/channels", async (c) => {
    reqCtx(c);
    return c.json(await importer().listSlackChannels());
  });
  // T-1167: 対応表・ロール結び (D1 だけ・Slack に触れない・管理者のみ)。
  const chanMap = (): SlackChannelMap => {
    if (!deps.slackChannelMap) throw errors.preconditionFailed("slack_channel_map_not_configured");
    return deps.slackChannelMap;
  };
  app.get("/chat/slack-sync/map", async (c) => {
    reqCtx(c);
    return c.json(await chanMap().list());
  });
  app.post("/chat/slack-sync/map", async (c) => {
    const ctx = reqCtx(c);
    return c.json(await chanMap().create(await readJson<unknown>(c), ctx.userId), 201);
  });
  app.put("/chat/slack-sync/map/:id", async (c) => {
    reqCtx(c);
    return c.json(await chanMap().update(c.req.param("id"), await readJson<unknown>(c)));
  });
  app.delete("/chat/slack-sync/map/:id", async (c) => {
    reqCtx(c);
    await chanMap().remove(c.req.param("id"));
    return c.body(null, 204);
  });
  app.get("/chat/slack-sync/channel-roles/:channelId", async (c) => {
    reqCtx(c);
    return c.json(await chanMap().listRoles(c.req.param("channelId")));
  });
  app.put("/chat/slack-sync/channel-roles/:channelId", async (c) => {
    const ctx = reqCtx(c);
    return c.json(await chanMap().setRoles(c.req.param("channelId"), await readJson<unknown>(c), ctx.userId));
  });
  // T-1167 PR3: 結んだロールから「期待するメンバー」を出す (読むだけ・Slack に触れない)。
  // 取れなかったら 502 相当で止める (0人扱いにしない)。
  app.get("/chat/slack-sync/expected-members/:channelId", async (c) => {
    const ctx = reqCtx(c);
    if (!deps.rosterPage) throw errors.preconditionFailed("roster_not_configured");
    const { channelId, roleIds } = await chanMap().listRoles(c.req.param("channelId"));
    const members = await expectedMembers(roleIds, deps.rosterPage(ctx));
    return c.json({ channelId, roleIds, members });
  });
  // T-1237: 照合 (読むだけ)。結んだロールの人と、対応表の Slack チャンネルの今のメンバーを比べる。
  // 保存しない・Slack に書かない (users.list と conversations.members だけ読む)。外す予定とは書かない。
  app.get("/chat/slack-sync/diff/:channelId", async (c) => {
    const ctx = reqCtx(c);
    if (!deps.rosterPage) throw errors.preconditionFailed("roster_not_configured");
    const channelId = c.req.param("channelId");
    const entry = (await chanMap().list()).items.find((e) => e.dubChannelId === channelId);
    if (!entry) throw errors.notFound("slack_channel_map", channelId);
    const { roleIds } = await chanMap().listRoles(channelId);
    const members = await expectedMembers(roleIds, deps.rosterPage(ctx));
    const snap = await importer().readSyncSnapshot(entry.slackChannelId);
    return c.json({
      channelId,
      slackChannelId: entry.slackChannelId,
      slackChannelName: entry.slackChannelName,
      roleIds,
      expectedCount: members.length,
      slackMemberCount: snap.memberIds.length,
      ...diffMembers(members, snap.users, snap.memberIds),
    });
  });
  // T-1167: read-only auth.test (team / bot / scopes). Same gate as the picker; no Slack write.
  app.get("/chat/slack-sync/whoami", async (c) => {
    reqCtx(c);
    return c.json(await importer().whoami());
  });
  app.get("/chat/slack-import/jobs", async (c) => {
    reqCtx(c);
    return c.json(await importer().listJobs(qNum(c.req.query("limit")) ?? 20));
  });
  app.post("/chat/slack-import/jobs", async (c) => {
    const ctx = reqCtx(c);
    const body = await readJson<{ channel?: unknown }>(c);
    if (typeof body.channel !== "string") throw errors.validationFailed([{ field: "channel", reason: "required" }]);
    const { job, created } = await importer().createJob(body.channel, ctx.userId);
    return c.json(job, created ? 201 : 200);
  });
  app.get("/chat/slack-import/jobs/:id", async (c) => {
    reqCtx(c);
    return c.json(await importer().getJob(c.req.param("id")));
  });
  app.post("/chat/slack-import/jobs/:id/step", async (c) => {
    reqCtx(c);
    return c.json(await importer().step(c.req.param("id")));
  });

  // ---- times channels (#850; admin) — Dub chat channels, owner = each member ----
  // Gated by 編集 + chat:times. preview = dry run (no writes); bulk = bounded batch, the
  // browser calls again while `remaining > 0`.
  const times = (): Times => {
    if (!deps.times) throw errors.preconditionFailed("times_not_configured");
    return deps.times;
  };
  app.get("/chat/times/preview", async (c) => {
    reqCtx(c);
    return c.json(await times().preview());
  });
  app.post("/chat/times/bulk", async (c) => {
    const { requestId } = reqCtx(c);
    const body = await readJson<{ userIds?: unknown }>(c);
    let userIds: string[] | undefined;
    if (body.userIds !== undefined) {
      if (!Array.isArray(body.userIds) || body.userIds.some((u) => typeof u !== "string")) {
        throw errors.validationFailed([{ field: "userIds", reason: "invalid" }]);
      }
      userIds = body.userIds as string[];
    }
    return c.json(await times().bulk(svc, requestId, userIds));
  });

  // ---- custom emoji (reactions render ":name:" as the image when a row exists) ----
  // List + image are 閲覧 (every chat reader renders reactions); the Slack import is 編集 +
  // chat:emoji_import (admin only by default). All three rules are in POLICY_TABLE.
  const emojis = (): CustomEmojis => {
    if (!deps.customEmoji) throw errors.preconditionFailed("custom_emoji_not_configured");
    return deps.customEmoji;
  };
  app.get("/chat/custom-emojis", async (c) => {
    reqCtx(c);
    return c.json(deps.customEmoji ? await deps.customEmoji.list() : { items: [] });
  });
  app.get("/chat/custom-emojis/:name/image", async (c) => {
    reqCtx(c);
    const img = await emojis().image(c.req.param("name"));
    if (!img) throw errors.notFound("custom_emoji", c.req.param("name"));
    // Stored bytes as-is (GIF animation kept). Raster types only (no SVG at import), and the
    // CSP/nosniff pair keeps a directly-opened image inert anyway.
    const headers: Record<string, string> = {
      "content-type": img.contentType,
      "cache-control": "private, max-age=86400",
      etag: img.etag,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    };
    if (c.req.header("if-none-match") === img.etag) {
      await img.body.cancel().catch(() => undefined);
      return new Response(null, { status: 304, headers });
    }
    return new Response(img.body as unknown as BodyInit, { status: 200, headers: { ...headers, "content-length": String(img.size) } });
  });
  app.post("/chat/custom-emojis/slack-import", async (c) => {
    const ctx = reqCtx(c);
    const body = await readJson<{ after?: unknown }>(c);
    if (body.after !== undefined && body.after !== null && typeof body.after !== "string") {
      throw errors.validationFailed([{ field: "after", reason: "invalid" }]);
    }
    return c.json(await emojis().importFromSlack(typeof body.after === "string" ? body.after : null, ctx.userId));
  });

  // ---- Slack bot アプリ (admin; 未公開) — イベントの中のアプリ。ボットはパスのイベントに属する ----
  // 表 (POLICY_TABLE) = app:slackbot:* + event:read の型レベル。ここ = そのイベントを呼び手が読めるか
  // (event-service に呼び手として聞く。読めない・無いイベントは 404) と、行の event_id での絞り込み。
  // 投稿先の候補は Slack ワークスペース単位なのでイベントの外 (/chat/slack-bots/channels)。
  const bots = (): SlackBots => {
    if (!deps.slackBots) throw errors.preconditionFailed("slack_bot_not_configured");
    return deps.slackBots;
  };
  const botEvent = async (c: Context): Promise<{ eventId: string; ctx: ReqCtx }> => {
    const ctx = reqCtx(c);
    const eventId = c.req.param("eventId") ?? "";
    if (!(await deps.eventClient.eventExists(ctx, eventId))) throw errors.notFound("event", eventId);
    return { eventId, ctx };
  };
  app.get("/chat/slack-bots/channels", async (c) => {
    reqCtx(c);
    return c.json(await bots().channels());
  });
  app.get("/chat/events/:eventId/slack-bots", async (c) => {
    const { eventId } = await botEvent(c);
    return c.json(deps.slackBots ? await deps.slackBots.list(eventId) : { items: [], configured: false });
  });
  app.post("/chat/events/:eventId/slack-bots", async (c) => {
    const { eventId, ctx } = await botEvent(c);
    return c.json(await bots().create(eventId, await readJson<unknown>(c), ctx.userId), 201);
  });
  app.put("/chat/events/:eventId/slack-bots/:id", async (c) => {
    const { eventId } = await botEvent(c);
    return c.json(await bots().update(eventId, c.req.param("id"), await readJson<unknown>(c)));
  });
  app.delete("/chat/events/:eventId/slack-bots/:id", async (c) => {
    const { eventId } = await botEvent(c);
    await bots().remove(eventId, c.req.param("id"));
    return c.body(null, 204);
  });
  app.post("/chat/events/:eventId/slack-bots/:id/send", async (c) => {
    const { eventId, ctx } = await botEvent(c);
    return c.json(await bots().send(eventId, c.req.param("id"), ctx.requestId, ctx.userId));
  });

  return app;
}
