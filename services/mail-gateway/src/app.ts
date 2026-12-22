// Hono app. Two disjoint surfaces on one Worker:
//   - internal (bare paths, reached via Service Binding): POST /send (idempotent),
//     /internal/*, /health/quota.
//   - external (mounted under /mail): /mail/outbox, /mail/messages, /mail/threads,
//     /mail/mailboxes, /mail/admin/*. The gateway strips only API_PREFIX and preserves the
//     segment, forwarding /api/v1/mail/* -> the binding as /mail/*, so external routes must
//     live under /mail (mirrors identity-roster's /identity).
//
// AUTHZ: no permission check in this file. `policyGate` is mounted on "*" below and derives
// both authn (the trusted x-dub-user-id header) and authz from POLICY_TABLE
// (src/policy-table.ts), which lists every route here — the internal-only ones included, so
// the old per-handler `if (!c.req.header(HEADERS.internal))` guards and the per-route
// `withAuth(key)` middleware are both gone. Do NOT add a permission check to a route or a
// handler; add the route to the table (test/policy-table.test.ts fails if you forget).
//
// What handlers DO still assert is per-resource / per-account SCOPE, which needs the
// request's data and therefore cannot live in a static table (see @dub/policy-gate's
// gate.ts header): `scopeOf` (own mail vs all accounts), `ownerOf` (personal rows) and the
// owner+status match on the scheduled-send mutations.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { DubError, errors, dubErrorHandler } from "@dub/errors";
import { createServiceClient, dubContext } from "@dub/http";
import type { RequestContext } from "@dub/http";
import { createAuthClient } from "@dub/auth-client";
import { policyGate, sharedAuthzGranter } from "@dub/policy-gate";
import { HEADERS, consoleSink } from "@dub/observability";
import { publishAudit } from "@dub/events";
import { nowIso } from "@dub/db";
import { common, mail, type identity, type sponsor } from "@dub/types";
import { parseContactsQuery, querySponsorContacts } from "./sponsor-sync";
import type { AppBindings } from "./env";
import { POLICY_TABLE } from "./policy-table";
import { DEFAULT_ARCHIVE_CC_ADDRESS, DEFAULT_OUTBOUND_PROVIDER, SERVICE_NAME } from "./config";
import { effectiveTuning, providerReadiness } from "./config-check";
import { emailRoutingReadiness } from "./email-routing";
import { registerEmailRoutingAdmin, registerEmailRoutingInternal } from "./email-routing-routes";
import { registerTeamListAdmin } from "./team-list-routes";
import { registerSharedMailboxes } from "./shared-mailbox-routes";
import { registerDrafts } from "./drafts";
import { registerManagedView } from "./managed-view";
import { registerTemplates } from "./templates";
import { canaryConfig, listProbes, toProbeView } from "./canary";
import { heartbeat } from "./monitor";
import { handleResendWebhook } from "./resend-webhook";
import { buildAuditEnv, buildBlobs, buildDb, buildSendDeps } from "./deps";
import { attachmentsFor, parkScheduledAttachments, releaseScheduledAttachments } from "./attachments";
import { isCompanyAddress, requiredSelfCc, resolveSendIdentity, withSelfCc } from "./from";
import { sendMail } from "./send";
import { deriveRateLimitStatus, parseCooldownSec } from "./rate-limit";
import { getAttachment, getInboundDetail, getInboundForAutomation, getSentDetail, latestFailedSend, listInbound, listSent, listMailboxes, listThread, listUserFlags, markInboundRead, setInboundReadState, upsertMailbox, upsertUserFlags, cancelScheduled, getScheduledDetail, insertScheduled, listScheduled, newScheduledId, updateScheduled, findScheduledRow, type InboundScope, type MailScope } from "./repo";
import { parseBulkRequest, parseListMessagesQuery, parseReadStateRequest, parseScheduleMailPatch, parseScheduleMailRequest, parseSendMailRequest } from "./validation";
import { applyBulkAction, countFolders, listInboundFolder } from "./folders";
import { getPrivateMailbox, parsePrivateMailboxPut, setPrivateMailbox } from "./private-mailbox";
import { assertTargetAllowed, getForwardSetting, parseForwardPatch, parseRegisterRequest, registerForwardTarget, removeForwardSetting, setForwardEnabled } from "./user-forward";
import { addBlock, assertBlockAllowed, listBlocks, loadMatcher, markBlocked, normalizeBlockValue, parseBlockRequest, removeBlock } from "./blocks";

/** Drop the compliance archive address (auto-CC'd on every send) from a DTO's Cc for
 *  display. It is an internal storage mailbox, not a person the user CC'd — showing it on
 *  every sent mail (and on replies-all that echo it back) is noise. Stored data keeps it. */
function hideArchiveCc<T extends { cc?: mail.MailAddress[] }>(item: T, archive: string | null): T {
  if (!archive || !item.cc) return item;
  const cc = item.cc.filter((a) => a.email.trim().toLowerCase() !== archive);
  if (cc.length > 0) item.cc = cc;
  else delete item.cc;
  return item;
}

export function createApp() {
  const app = new Hono<AppBindings>();

  app.onError(dubErrorHandler({ service: SERVICE_NAME }));
  app.use("*", dubContext({ allowGenerate: true }));

  const ctxOf = (c: Context<AppBindings>): RequestContext => c.get("dubCtx");
  const dbOf = (c: Context<AppBindings>) => buildDb(c.env, ctxOf(c).requestId);
  const sendStatus = async (c: Context<AppBindings>): Promise<Response> => {
    const cooldownSec = parseCooldownSec(c.env.MAIL_RATE_LIMIT_COOLDOWN_SEC);
    const latest = await latestFailedSend(dbOf(c));
    const rateLimit = deriveRateLimitStatus(latest, Date.now(), cooldownSec);
    return c.json({
      service: SERVICE_NAME,
      provider: (c.env.MAIL_OUTBOUND_PROVIDER ?? DEFAULT_OUTBOUND_PROVIDER).toLowerCase(),
      rateLimit,
    });
  };
  // Same expression as buildSendDeps' archiveCc, so the hidden address is exactly the one
  // auto-CC'd on send (empty string = archive CC disabled = nothing hidden).
  const archiveOf = (c: Context<AppBindings>): string | null =>
    (c.env.MAIL_ARCHIVE_CC ?? DEFAULT_ARCHIVE_CC_ADDRESS).trim().toLowerCase() || null;

  // ---- THE authorization layer. Mounted on every route, so it runs before every handler
  // including the ones registered below it; a route absent from POLICY_TABLE is denied
  // (403), never served. It replaces BOTH the per-route `withAuth(key)` middleware (=
  // requireAuth + requirePermission) AND the hand-rolled `x-dub-internal` checks that used
  // to sit inside four handlers — the latter are now the INTERNAL rule form, so the
  // internal-only routes are visible in the table instead of hiding in handler bodies.
  // `dubContext` above is pure x-dub-* header parsing (it makes no authorization decision)
  // and stays first so the gate's identity /authz/check call carries this request's
  // correlation id.
  //
  // The granter needs the identity Service Binding, which only exists per request (c.env),
  // so the gate instance is built here rather than at module scope. `as MiddlewareHandler`
  // is a typing bridge only: policyGate is declared for an app whose Variables are exactly
  // PolicyGateVars, while this app's Vars EXTENDS PolicyGateVars and adds Bindings, and
  // Hono's Context<E> is not comparable across that difference.
  app.use("*", (c, next) => {
    const gate = policyGate({
      service: SERVICE_NAME,
      table: POLICY_TABLE,
      // sharedAuthzGranter, not createAuthzGranter: the decision cache ADR 0004 requires is
      // memoized per Env, so it survives across requests served by the same isolate instead
      // of being freshly empty on every one (identity-roster sits on the hot path). The two
      // dangerous keys in this table (mail:send, mail:admin) are never cached regardless.
      granted: sharedAuthzGranter(c.env, c.env.SVC_IDENTITY, {
        caller: SERVICE_NAME,
        requestId: ctxOf(c).requestId,
      }),
    }) as MiddlewareHandler;
    return gate(c, next);
  });

  // The signed-in user. policyGate publishes it on every key-gated route (it 401s when the
  // trusted x-dub-user-id header is absent), so on every route that calls this it is set;
  // the throw is fail-closed insurance rather than silently scoping to "" if a rule is ever
  // changed to one that does not guarantee an actor.
  const ownerOf = (c: Context<AppBindings>): string => {
    const userId = c.get("userId");
    if (!userId) throw errors.forbidden("account scope requires an authenticated user");
    return userId;
  };
  // Read scope for the account-isolated read routes — a layer-2 (per-account) assertion,
  // which is why it stays here and not in the table: a caller holding `mail:read_all`
  // (oversight: admin / info@ / admin@) reads EVERY account's mail, so the owner filter is
  // dropped ({ readAll: true }); everyone else stays scoped to their own userId (#169,
  // fail-closed). The table has already established that the caller holds メール閲覧 +
  // mail:read before any of this runs. `mail:read_all` is `dangerous` in
  // PERMISSION_CATALOG, so @dub/auth-client re-asks identity every time (never cached).
  const scopeOf = async (c: Context<AppBindings>): Promise<MailScope> => {
    const userId = ownerOf(c);
    const client = createAuthClient({ identityBinding: c.env.SVC_IDENTITY, serviceName: SERVICE_NAME });
    const readAll = await client.hasPermission(
      userId,
      common.DUB_DEFAULT_ORG_ID,
      { permission: "mail:read_all" },
      { requestId: ctxOf(c).requestId },
    );
    return readAll ? { readAll: true, viewer: userId } : userId;
  };
  // INBOUND read scope: `scopeOf` widened by role sharing. A caller whose org-wide role
  // carries `mail:read_role_shared` also sees inbound mail owned by the other holders of
  // THAT role, and a role granted cross-role visibility in ロール管理 also sees the holders
  // of its target roles (identity-roster resolves both). Inbound only — Sent /
  // Scheduled / flags keep `scopeOf` / `ownerOf`. Fail-closed: if the identity call fails the
  // caller falls back to their own mail. Skipped entirely under read_all.
  const inboundScopeOf = async (c: Context<AppBindings>): Promise<InboundScope> => {
    const scope = await scopeOf(c);
    if (typeof scope !== "string") return scope;
    try {
      const client = createServiceClient(c.env.SVC_IDENTITY, { service: "identity-roster", caller: SERVICE_NAME });
      const res = await client.get<{ userIds?: unknown }>(
        ctxOf(c),
        `/internal/users/${encodeURIComponent(scope)}/mail-visible-users`,
      );
      const peers = Array.isArray(res?.userIds) ? res.userIds.filter((id): id is string => typeof id === "string" && id !== scope) : [];
      return peers.length > 0 ? { userIds: [scope, ...peers], viewer: scope } : scope;
    } catch {
      return scope;
    }
  };

  // ---- health (PUBLIC in the table — the one route here that is, see policy-table.ts)
  app.get("/internal/health", (c) => c.json({ status: "ok", service: SERVICE_NAME }));

  // ---- readiness: INTERNAL in the table. Reports whether the configured provider is
  // actually wired (credentials present) + non-secret tuning, so a deploy smoke-test can
  // gate on it. NEVER echoes a secret value. 200 when ready, 503 when not (issues listed).
  app.get("/internal/health/ready", (c) => {
    const readiness = providerReadiness(c.env);
    return c.json(
      { service: SERVICE_NAME, ...readiness, tuning: effectiveTuning(c.env), emailRouting: emailRoutingReadiness(c.env) },
      readiness.ready ? 200 : 503,
    );
  });

  // ---- POST /send: internal-binding only (design §2/§6). INTERNAL in the table, which is
  // what 403s a caller without x-dub-internal (the gateway also 404s it via
  // internalOnlyPaths). Idempotency-Key required (二重送信ゼロ).
  app.post("/send", async (c) => {
    const ctx = ctxOf(c);

    // The CONDITIONAL half of the old guard, kept deliberately: if a user is on the call,
    // that user must hold mail:send (dangerous -> always fresh). It stays here rather than
    // moving into the table because it is a function of the REQUEST — most calls to this
    // route are system-origin and propagate no x-dub-user-id (a cron drain, a notification
    // fan-out), so `internalWithKeys(["mail:send"])` would 401 exactly the callers the route
    // exists for, while plain INTERNAL alone would let one compromised s2s caller send as
    // any user. See policy-table.ts's note on this route.
    const userId = c.req.header(HEADERS.userId);
    if (userId) {
      const authClient = createAuthClient({ identityBinding: c.env.SVC_IDENTITY, serviceName: SERVICE_NAME });
      const allowed = await authClient.hasPermission(
        userId,
        common.DUB_DEFAULT_ORG_ID,
        { permission: "mail:send" },
        { fresh: true, requestId: ctx.requestId },
      );
      if (!allowed) throw errors.forbidden("permission denied: mail:send");
    }

    const idempotencyKey = c.req.header(HEADERS.idempotencyKey);
    if (!idempotencyKey) throw new DubError("MAIL_INVALID_REQUEST", "Idempotency-Key header required", { status: 400 });

    const req = parseSendMailRequest(await c.req.json().catch(() => null));
    assertAttachmentsSupported(c, req);
    const requester = c.req.header(HEADERS.caller) ?? userId ?? "unknown";
    // Owner = the user on the call (Sent-folder scope); null for a pure system send.
    const deps = buildSendDeps(c.env, ctx, undefined, undefined, userId ?? null);
    const { response, status } = await sendMail(deps, req, idempotencyKey, requester);
    return c.json(response satisfies mail.SendMailResponse, status === "duplicate" ? 200 : 202);
  });

  // ===================== external surface (/mail/*) =====================
  // Mounted under /mail so gateway-forwarded /api/v1/mail/* (segment preserved) matches.
  // Internal callers (Service Bindings) address /send and /internal/* directly — those
  // stay at bare paths on the root app below and are unaffected.
  const ext = new Hono<AppBindings>();

  // ---- POST /outbox: USER-FACING compose+send (design 統合波). Unlike /send (internal
  // binding, system-origin), this is reachable through api-gateway with the caller's
  // session identity: メール編集 + mail:send in the table. Idempotency-Key is optional here
  // (UI submit) — a fresh one is minted when absent so a retried submit is still safe.
  // Shares the exact send core, so 二重送信ゼロ still holds per key.
  ext.post("/outbox", async (c) => {
    const ctx = ctxOf(c);
    const userId = c.req.header(HEADERS.userId) ?? null;
    // A browser-supplied key (passed through api-gateway) is scoped to the session user so
    // one account can never collide with — or replay — another account's send.
    const clientKey = c.req.header(HEADERS.idempotencyKey);
    const idempotencyKey = clientKey ? `outbox:${userId ?? "anon"}:${clientKey}` : crypto.randomUUID();
    const req = parseSendMailRequest(await c.req.json().catch(() => null));
    assertAttachmentsSupported(c, req);
    const requester = userId ?? "unknown";
    // From resolution:
    //  - a REPLY (inReplyTo present) goes out as the shared mailbox the parent was
    //    addressed to (e.g. info@), so the external correspondent sees a consistent
    //    identity AND their reply returns to that Worker-routed address (loop closes).
    //  - a fresh compose uses the logged-in user's own @developershub.jp address, with a
    //    safe info@ fallback for non-roster / non-company callers. See from.ts.
    //  - a From the composer picked (req.fromAddress) wins: their own address, or a shared
    //    mailbox (共用アドレス, 0027) they may send as — checked here on every send (else 403).
    const identity = await resolveSendIdentity(c.env, ctx, dbOf(c), userId, req);
    // Owner = the signed-in user so this send shows only in THEIR Sent folder (#169).
    const deps = buildSendDeps(c.env, ctx, undefined, identity.fromAddress, userId, identity);
    // A From that is not the sender's own always Cc's the sender (必須, whatever the client sent).
    const { response, status } = await sendMail(deps, withSelfCc(req, identity.selfCc), idempotencyKey, requester);
    return c.json(response satisfies mail.SendMailResponse, status === "duplicate" ? 200 : 202);
  });

  // ---- read routes: メール閲覧 + mail:read in the table (organizer 以上). Each handler's
  // only remaining job on the authorization side is `inboundScopeOf` — WHOSE mail this
  // caller may see — which the table cannot answer.
  ext.get("/messages", async (c) => {
    const q = parseListMessagesQuery(c.req.query());
    if (q.folder !== undefined) {
      // Folder view: conversation-paged with blocked senders + the viewer's flags applied in
      // SQL before the limit, so every page is full (see folders.ts). Blocked items only ever
      // appear in folder=blocked (or trash), already flagged.
      const viewer = ownerOf(c);
      const folderPage = await listInboundFolder(dbOf(c), {
        scope: await inboundScopeOf(c),
        viewer,
        folder: q.folder,
        limit: q.limit,
        ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
        ...(q.q !== undefined ? { q: q.q } : {}),
        ...(q.withTotal === false ? { withTotal: false } : {}),
        filters: q.filters,
      });
      for (const m of folderPage.items) hideArchiveCc(m, archiveOf(c));
      markBlocked(folderPage.items, await loadMatcher(dbOf(c), viewer));
      return c.json(folderPage satisfies mail.MailMessagePage);
    }
    const page = await listInbound(dbOf(c), { ...q, ownerUserId: await inboundScopeOf(c), viewer: ownerOf(c) });
    for (const m of page.items) hideArchiveCc(m, archiveOf(c));
    // Sender block list (0021): flag, never filter — the client files blocked mail under
    // ブロック済み, and unblocking restores it because nothing was hidden server-side.
    markBlocked(page.items, await loadMatcher(dbOf(c), ownerOf(c)));
    return c.json(page satisfies common.Paginated<mail.MailMessageListItem>);
  });

  ext.get("/messages/:id", async (c) => {
    const db = dbOf(c);
    const msg = await getInboundDetail(db, c.req.param("id"), await inboundScopeOf(c), ownerOf(c));
    if (!msg) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `message not found: ${c.req.param("id")}`, { status: 404 });
    hideArchiveCc(msg, archiveOf(c));
    markBlocked([msg], await loadMatcher(db, ownerOf(c)));
    const attachments = await attachmentsFor(db, "inbound", msg.id);
    if (attachments.length > 0) msg.attachments = attachments;
    return c.json(msg satisfies mail.MailMessageDetail);
  });

  // Conversations + unread per folder view for the sidebar badges (same SQL predicates as the
  // folder list, so a badge and the list it opens can never disagree). メール閲覧 + mail:read.
  ext.get("/counts", async (c) => {
    const counts = await countFolders(dbOf(c), await inboundScopeOf(c), ownerOf(c));
    return c.json(counts satisfies mail.MailFolderCounts);
  });

  // Mark a message read (opened in the inbox). Idempotent: re-opening is a no-op.
  // メール閲覧 + mail:read is sufficient. Only the caller's own mail is flipped; another
  // account's (read_all / role sharing) is view-only and answers 200 unchanged.
  // Gmail's 既読にする / 未読にする over a whole selection. Only the caller's own copies change,
  // and an id they have no copy of is skipped, so this needs no per-message scope check.
  ext.post("/read-state", async (c) => {
    const { ids, read } = parseReadStateRequest(await c.req.json().catch(() => null));
    await setInboundReadState(dbOf(c), ids, ownerOf(c), read);
    return c.json({ updated: ids.length, read });
  });

  // 全件選択: one action over a whole view, loaded by the client or not. Everything it changes
  // is the caller's own (their read stamps, their flags), so 閲覧 is the right tier here too.
  ext.post("/bulk", async (c) => {
    const { folder, action } = parseBulkRequest(await c.req.json().catch(() => null));
    const updated = await applyBulkAction(dbOf(c), await inboundScopeOf(c), ownerOf(c), folder, action);
    return c.json({ updated });
  });

  ext.post("/messages/:id/read", async (c) => {
    const { found } = await markInboundRead(dbOf(c), c.req.param("id"), await inboundScopeOf(c), ownerOf(c));
    if (!found) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `message not found: ${c.req.param("id")}`, { status: 404 });
    return c.json({ read: true } satisfies mail.MailMessageState);
  });

  // ---- Sent folder (mail:read): the send-log projected as a Gmail-style Sent list +
  // detail. Only delivered (status='sent') rows are listed; pending/failed never show.
  ext.get("/sent", async (c) => {
    const q = parseListMessagesQuery(c.req.query());
    const page = await listSent(dbOf(c), {
      ownerUserId: await scopeOf(c),
      viewer: ownerOf(c),
      inboundScope: await inboundScopeOf(c),
      limit: q.limit,
      ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
      ...(q.q !== undefined ? { q: q.q } : {}),
      filters: q.filters,
    });
    for (const m of page.items) hideArchiveCc(m, archiveOf(c));
    return c.json(page satisfies common.Paginated<mail.MailSentListItem>);
  });

  ext.get("/sent/:id", async (c) => {
    const db = dbOf(c);
    const msg = await getSentDetail(db, c.req.param("id"), await scopeOf(c), ownerOf(c));
    if (!msg) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `sent message not found: ${c.req.param("id")}`, { status: 404 });
    hideArchiveCc(msg, archiveOf(c));
    const attachments = await attachmentsFor(db, "sent", msg.id);
    if (attachments.length > 0) msg.attachments = attachments;
    return c.json(msg satisfies mail.MailSentDetail);
  });

  // ---- Scheduled send (予約送信 / 予約投稿). ADDITIVE resource: create/list/edit/cancel a
  // compose parked for a future time. Delivery is done by the cron drain (scheduled-send.ts)
  // via the SAME send core, so 二重送信ゼロ / Sent folder / archive-CC all hold. Create/edit/
  // cancel need メール編集 + mail:send (they queue/alter an outbound); list/read need
  // メール閲覧 + mail:read. On top of that the mutations assert owner + status here.
  ext.post("/scheduled", async (c) => {
    const ctx = ctxOf(c);
    const userId = ownerOf(c);
    const parsed = parseScheduleMailRequest(await c.req.json().catch(() => null));
    assertAttachmentsSupported(c, parsed);
    // Resolve the envelope From now (same rules as /outbox) so the Scheduled list shows the
    // real From and the drain need not resolve later. A picked shared mailbox is checked now
    // and again by the drain (the right can be gone by then).
    const { fromAddress, picked, selfCc } = await resolveSendIdentity(c.env, ctx, dbOf(c), userId, parsed);
    // Same forced Cc as /outbox, stored on the row (the drain and PATCH keep it there).
    const req = withSelfCc(parsed, selfCc);
    const id = newScheduledId();
    // Park the files FIRST (R2 bytes + metadata keyed to the pre-minted id): a storage
    // failure 503s before any row exists, so a schedule can never go out file-less.
    const blobs = buildBlobs(c.env);
    if (blobs && req.attachments && req.attachments.length > 0) {
      await parkScheduledAttachments({ db: dbOf(c), blobs, orgId: common.DUB_DEFAULT_ORG_ID }, id, req.attachments);
    }
    await insertScheduled(dbOf(c), {
      id,
      ownerUserId: userId,
      toJson: JSON.stringify(req.to),
      ccJson: JSON.stringify(req.cc ?? []),
      bccJson: req.bcc && req.bcc.length > 0 ? JSON.stringify(req.bcc) : null,
      subject: req.subject,
      textBody: req.textBody,
      htmlBody: req.htmlBody ?? null,
      inReplyTo: req.inReplyTo ?? null,
      fromAddress,
      scheduledAt: req.scheduledAt,
      sharedMailbox: picked,
    });
    return c.json({ id, scheduledAt: req.scheduledAt, status: "scheduled" } satisfies mail.ScheduleMailResponse, 202);
  });

  ext.get("/scheduled", async (c) => {
    const q = parseListMessagesQuery(c.req.query());
    const page = await listScheduled(dbOf(c), { ownerUserId: await scopeOf(c), limit: q.limit, ...(q.cursor !== undefined ? { cursor: q.cursor } : {}) });
    return c.json(page satisfies common.Paginated<mail.ScheduledSendListItem>);
  });

  ext.get("/scheduled/:id", async (c) => {
    const detail = await getScheduledDetail(dbOf(c), c.req.param("id"), await scopeOf(c));
    if (!detail) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `scheduled send not found: ${c.req.param("id")}`, { status: 404 });
    return c.json(detail satisfies mail.ScheduledSendDetail);
  });

  // Edit / reschedule — only while still 'scheduled'. A row already sent/canceled 404s
  // (fail-closed) rather than silently no-op'ing.
  ext.patch("/scheduled/:id", async (c) => {
    const id = c.req.param("id");
    const owner = ownerOf(c);
    const patch = parseScheduleMailPatch(await c.req.json().catch(() => null));
    // Sent as a shared address / team list: an edit of To or Cc cannot drop the sender's Cc.
    let ccJson = patch.cc !== undefined ? JSON.stringify(patch.cc) : undefined;
    if (patch.to !== undefined || patch.cc !== undefined) {
      const row = await findScheduledRow(dbOf(c), id, owner);
      if (row?.shared_mailbox && row.owner_user_id) {
        const self = await requiredSelfCc(c.env, ctxOf(c), row.owner_user_id);
        const to = patch.to ?? (JSON.parse(row.to_json) as mail.MailAddress[]);
        const cc = patch.cc ?? (row.cc_json ? (JSON.parse(row.cc_json) as mail.MailAddress[]) : []);
        ccJson = JSON.stringify(withSelfCc({ to, cc }, self).cc ?? []);
      }
    }
    const changed = await updateScheduled(dbOf(c), id, owner, {
      ...(patch.to !== undefined ? { toJson: JSON.stringify(patch.to) } : {}),
      ...(ccJson !== undefined ? { ccJson } : {}),
      ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
      ...(patch.textBody !== undefined ? { textBody: patch.textBody } : {}),
      ...(patch.htmlBody !== undefined ? { htmlBody: patch.htmlBody } : {}),
      ...(patch.scheduledAt !== undefined ? { scheduledAt: patch.scheduledAt } : {}),
    });
    if (changed === 0) {
      // Distinguish "not yours / gone" from "no longer editable" for a clearer message.
      const existing = await findScheduledRow(dbOf(c), id, owner);
      if (!existing) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `scheduled send not found: ${id}`, { status: 404 });
      throw new DubError("MAIL_INVALID_REQUEST", `scheduled send is no longer editable (status=${existing.status})`, { status: 409 });
    }
    const detail = await getScheduledDetail(dbOf(c), id, owner);
    if (!detail) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `scheduled send not found: ${id}`, { status: 404 });
    return c.json(detail satisfies mail.ScheduledSendDetail);
  });

  // Cancel (取消) — flips status to 'canceled' while still 'scheduled'.
  ext.delete("/scheduled/:id", async (c) => {
    const id = c.req.param("id");
    const owner = ownerOf(c);
    const changed = await cancelScheduled(dbOf(c), id, owner);
    if (changed === 0) {
      const existing = await findScheduledRow(dbOf(c), id, owner);
      if (!existing) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `scheduled send not found: ${id}`, { status: 404 });
      throw new DubError("MAIL_INVALID_REQUEST", `scheduled send is no longer cancelable (status=${existing.status})`, { status: 409 });
    }
    await releaseScheduledAttachments({ db: dbOf(c), blobs: buildBlobs(c.env), ctx: ctxOf(c) }, id);
    return c.json({ id, status: "canceled" });
  });

  ext.get("/threads/:id", async (c) => {
    const db = dbOf(c);
    const threadId = c.req.param("id");
    const messages = await listThread(db, threadId, await inboundScopeOf(c), ownerOf(c));
    if (messages.length === 0) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `thread not found: ${threadId}`, { status: 404 });
    markBlocked(messages, await loadMatcher(db, ownerOf(c)));
    for (const m of messages) {
      hideArchiveCc(m, archiveOf(c));
      const attachments = await attachmentsFor(db, "inbound", m.id);
      if (attachments.length > 0) m.attachments = attachments;
    }
    return c.json({ id: threadId, messages } satisfies mail.MailThread);
  });

  // ---- attachment download (mail:read). Streams the R2 body with a download disposition.
  // Scoped by (message kind, message id, attachment id) so a mismatched id 404s. 503 when
  // the R2 bucket is not bound (feature off — fails loud, never silently serves nothing).
  const downloadAttachment = (kind: "inbound" | "sent") => async (c: Context<AppBindings>) => {
    const blobs = buildBlobs(c.env);
    if (!blobs) throw new DubError("MAIL_ATTACHMENTS_UNCONFIGURED", "attachment storage not configured", { status: 503 });
    const messageId = c.req.param("id") ?? "";
    const attId = c.req.param("attId") ?? "";
    // Same account scope as the message detail: an attachment of mail you cannot open is 404.
    const visible =
      kind === "inbound"
        ? await getInboundDetail(dbOf(c), messageId, await inboundScopeOf(c), ownerOf(c))
        : await getSentDetail(dbOf(c), messageId, await scopeOf(c), ownerOf(c));
    if (!visible) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `attachment not found: ${attId}`, { status: 404 });
    const row = await getAttachment(dbOf(c), kind, messageId, attId);
    if (!row) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `attachment not found: ${attId}`, { status: 404 });
    // A 'dropped_*' stub (改善#2: too large / truncated) has no R2 body — never fetch it.
    // 409 (not 404) so the UI can distinguish "unstorable" from "unknown id".
    if (row.status && row.status !== "stored") {
      throw new DubError("MAIL_ATTACHMENT_NOT_STORED", `attachment not stored (${row.status}): ${attId}`, { status: 409 });
    }
    const obj = await blobs.get(row.r2_key);
    if (!obj) throw new DubError("MAIL_MESSAGE_NOT_FOUND", "attachment body missing", { status: 404 });
    return new Response(obj.body, {
      status: 200,
      headers: {
        "content-type": row.mime_type || obj.contentType,
        "content-length": String(obj.size),
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      },
    });
  };
  ext.get("/messages/:id/attachments/:attId", downloadAttachment("inbound"));
  ext.get("/sent/:id/attachments/:attId", downloadAttachment("sent"));

  // ---- per-user thread flags (改善#8): star/archive/trash persisted server-side so they
  // survive a reload. PERSONAL to the signed-in user (never read_all): an admin's stars are
  // their own — `ownerOf`, not `scopeOf`, is the scope here and that is deliberate.
  // メール閲覧 + mail:read is sufficient (organizing mail you can see). GET returns every
  // stored flag row for the user; POST upserts one thread's flags (PATCH: only sent flags
  // change). A missing thread row means all-false (default), so the client seeds from GET.
  ext.get("/flags", async (c) => {
    const items = await listUserFlags(dbOf(c), ownerOf(c));
    return c.json({ items } satisfies { items: mail.MailThreadFlags[] });
  });

  ext.post("/flags/:threadId", async (c) => {
    const threadId = c.req.param("threadId");
    const patch = parseFlagsPatch(await c.req.json().catch(() => null));
    const flags = await upsertUserFlags(dbOf(c), ownerOf(c), threadId, patch);
    return c.json(flags satisfies mail.MailThreadFlags);
  });

  // ---- sender block list (この送信者をブロック, 0021). PERSONAL like flags: `ownerOf`, never
  // read_all — an admin's block list is their own. メール閲覧 + mail:read (it only changes how
  // the caller's own view files mail they can already see; nothing is deleted or bounced).
  // Mutations are audited (success / failure) like the email-routing admin routes.
  ext.get("/blocks", async (c) => {
    const items = await listBlocks(dbOf(c), ownerOf(c));
    return c.json({ items } satisfies { items: mail.MailSenderBlock[] });
  });

  ext.post("/blocks", async (c) => {
    const owner = ownerOf(c);
    const body: unknown = await c.req.json().catch(() => null);
    const resourceId = typeof (body as { value?: unknown } | null)?.value === "string" ? String((body as { value: string }).value).trim().toLowerCase() : "";
    return auditedBlock(c, "mail.sender_block.create", resourceId, async () => {
      const req = parseBlockRequest(body);
      assertBlockAllowed(req, await ownAddressOf(c, owner));
      const { block, created } = await addBlock(dbOf(c), owner, req);
      return c.json(block satisfies mail.MailSenderBlock, created ? 201 : 200);
    });
  });

  ext.delete("/blocks/:value", async (c) => {
    const owner = ownerOf(c);
    const value = normalizeBlockValue(c.req.param("value"));
    return auditedBlock(c, "mail.sender_block.delete", value, async () => {
      const removed = await removeBlock(dbOf(c), owner, value);
      if (!removed) throw new DubError("MAIL_BLOCK_NOT_FOUND", `not blocked: ${value}`, { status: 404 });
      return c.json({ value, blocked: false });
    });
  });

  // ---- sender icons: email -> avatar of the Dub user behind it (roster avatarUrl). Only
  // active roster users that set an icon resolve; anything else is absent and the client
  // keeps its initial. Best-effort: an identity failure answers {} rather than an error.
  ext.post("/avatars", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { emails?: unknown } | null;
    if (!Array.isArray(body?.emails)) throw errors.validationFailed([{ field: "emails", reason: "required" }]);
    const emails = [...new Set(body.emails.filter((e): e is string => typeof e === "string").map((e) => e.trim().toLowerCase()).filter(Boolean))];
    if (emails.length > mail.MAIL_AVATAR_LOOKUP_LIMIT) {
      throw errors.validationFailed([{ field: "emails", reason: "too_long", message: `max ${mail.MAIL_AVATAR_LOOKUP_LIMIT}` }]);
    }
    if (emails.length === 0) return c.json({ avatars: {} } satisfies mail.MailAvatarsResponse);
    try {
      const client = createServiceClient(c.env.SVC_IDENTITY, { service: "identity-roster", caller: SERVICE_NAME });
      const res = await client.post<{ avatars?: Record<string, unknown> }, { emails: string[] }>(ctxOf(c), "/internal/users/avatars", { emails });
      const avatars: Record<string, string> = {};
      for (const [email, url] of Object.entries(res?.avatars ?? {})) if (typeof url === "string") avatars[email] = url;
      return c.json({ avatars } satisfies mail.MailAvatarsResponse);
    } catch {
      return c.json({ avatars: {} } satisfies mail.MailAvatarsResponse);
    }
  });

  // ---- per-user opt-in auto-forward (Gmail 自動転送, 0023). PERSONAL like blocks: `ownerOf`
  // only — it forwards nothing but mail delivered TO the caller, to an address the caller
  // proved they own (Cloudflare's verification link). Mutations are audited.
  ext.get("/forward", async (c) => {
    return c.json((await getForwardSetting(dbOf(c), c.env, ownerOf(c))) satisfies mail.MailForwardSetting);
  });

  ext.put("/forward", async (c) => {
    const owner = ownerOf(c);
    const body: unknown = await c.req.json().catch(() => null);
    return audited(c, "mail.user_forward.register", "mail_user_forward", owner, async () => {
      const { target } = parseRegisterRequest(body);
      assertTargetAllowed(c.env, target, await ownAddressOf(c, owner));
      return c.json((await registerForwardTarget(dbOf(c), c.env, owner, target)) satisfies mail.MailForwardSetting);
    });
  });

  ext.patch("/forward", async (c) => {
    const owner = ownerOf(c);
    const body: unknown = await c.req.json().catch(() => null);
    return audited(c, "mail.user_forward.update", "mail_user_forward", owner, async () => {
      const { enabled } = parseForwardPatch(body);
      return c.json((await setForwardEnabled(dbOf(c), c.env, owner, enabled)) satisfies mail.MailForwardSetting);
    });
  });

  ext.delete("/forward", async (c) => {
    const owner = ownerOf(c);
    return audited(c, "mail.user_forward.delete", "mail_user_forward", owner, async () =>
      c.json((await removeForwardSetting(dbOf(c), c.env, owner)) satisfies mail.MailForwardSetting),
    );
  });

  // ---- 本人だけが読める受信箱 (T-914, 0030). PERSONAL: `ownerOf` only, so nobody — admin
  // included — can switch another account's mailbox back to visible. Mutations are audited.
  ext.get("/private-mailbox", async (c) => {
    return c.json((await getPrivateMailbox(dbOf(c), ownerOf(c))) satisfies mail.MailPrivateMailboxSetting);
  });

  ext.put("/private-mailbox", async (c) => {
    const owner = ownerOf(c);
    const body: unknown = await c.req.json().catch(() => null);
    return audited(c, "mail.private_mailbox.update", "mail_private_mailbox", owner, async () => {
      const { enabled } = parsePrivateMailboxPut(body);
      const email = enabled ? await ownAddressOf(c, owner) : null;
      return c.json((await setPrivateMailbox(dbOf(c), owner, email, enabled)) satisfies mail.MailPrivateMailboxSetting);
    });
  });

  // ---- mailbox admin: the bare `mail:admin` key in the table (org infrastructure, not the
  // メール app's own surface — see policy-table.ts for why no app tier is paired here).
  ext.get("/mailboxes", async (c) => {
    const items = await listMailboxes(dbOf(c));
    return c.json({ items } satisfies { items: mail.Mailbox[] });
  });

  ext.post("/mailboxes/:id", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => null)) as { address?: unknown } | null;
    if (!body || typeof body.address !== "string") {
      throw new DubError("MAIL_INVALID_REQUEST", "address required", { status: 400 });
    }
    await upsertMailbox(dbOf(c), id, body.address);
    return c.json({ id, address: body.address }, 200);
  });

  // ---- email-routing admin: `mail:admin` in the table. Proxies the Cloudflare Email
  // Routing API to issue @developershub.jp addresses + manage forwarding rules from the
  // admin console. Every one of its 12 routes is listed individually in POLICY_TABLE, so a
  // route added in that file without a table line is denied and turns coverage red.
  registerEmailRoutingAdmin(ext);
  registerTeamListAdmin(ext);
  registerSharedMailboxes(ext);
  registerDrafts(ext);
  // 自分の班・チームのメンバーのメールを読み取り専用で見る (#942). Range check is handler-side there.
  registerManagedView(ext, { ownerOf, hideArchive: (c, item) => hideArchiveCc(item, archiveOf(c)) });
  registerTemplates(ext);

  // Send-health for the admin shell's rate-limit banner (GET /api/v1/mail/status, mail:admin in
  // the table): the same secret-free report as /internal/status.
  ext.get("/status", (c) => sendStatus(c));

  // ---- production canary results (read-only; `mail:admin` in the table). Recent synthetic
  // mail probes, newest first, plus the effective config (null = disabled).
  ext.get("/admin/canary/probes", async (c) => {
    const n = Number.parseInt(c.req.query("limit") ?? "", 10);
    const limit = Number.isFinite(n) && n >= 1 && n <= 200 ? n : 50;
    const rows = await listProbes(dbOf(c), limit);
    return c.json({ config: canaryConfig(c.env), items: rows.map(toProbeView) });
  });

  // ---- production mail monitor state (#898; `mail:admin` in the table). One row per check.
  ext.get("/admin/monitor", async (c) => c.json(await heartbeat(c.env, dbOf(c))));

  app.route("/mail", ext);
  registerEmailRoutingInternal(app);

  // ---- monitor heartbeat (INTERNAL in the table). 200 while the cron-driven monitor keeps
  // running (or it is off), 503 when it went stale — app-health-monitor alerts on that.
  app.get("/internal/monitor/heartbeat", async (c) => {
    const view = await heartbeat(c.env, dbOf(c));
    return c.json(view, view.fresh ? 200 : 503);
  });

  // ---- status: live send-health self-report (INTERNAL in the table). Derives "directly
  // rate-limited" from the send-log so an operator dashboard (fe7 admin) can surface it. The
  // provider's own 429 already carries the exact Retry-After to the caller; this endpoint
  // reports whether we are still inside the cooldown window plus an ETA estimate.
  app.get("/internal/status", (c) => sendStatus(c));

  // mail-automation's message fetch (INTERNAL in the table). mail.message.received carries the
  // RFC Message-Id, and the consumer is system-origin (no user), so the user-facing
  // /mail/messages/:id (mail_inbound.id + owner scope) cannot serve it.
  app.get("/internal/messages/:id", async (c) => {
    const msg = await getInboundForAutomation(dbOf(c), c.req.param("id"));
    if (!msg) throw new DubError("MAIL_MESSAGE_NOT_FOUND", `message not found: ${c.req.param("id")}`, { status: 404 });
    return c.json(msg);
  });

  // スポンサーのメール連携 (member-service → ここ, s2s のみ)。登録アドレスとのメールの集計。
  app.post("/internal/sponsor/contacts", async (c) => {
    const q = parseContactsQuery(await c.req.json().catch(() => null));
    if (!q) throw errors.validationFailed([{ field: "addresses", reason: "invalid" }]);
    const contacts = await querySponsorContacts(dbOf(c), q);
    return c.json({ contacts } satisfies sponsor.MailContactsResponse);
  });

  // ---- ops: quota/health self-report (INTERNAL in the table, minimal in the CF-routing
  // model).
  app.get("/health/quota", (c) => {
    return c.json({ service: SERVICE_NAME, provider: c.env.MAIL_OUTBOUND_PROVIDER ?? DEFAULT_OUTBOUND_PROVIDER, inboundTransport: "cf-email-routing" });
  });

  // ---- Resend delivery-problem webhook (INTERNAL in the table: api-gateway's PUBLIC
  // /api/v1/public/webhooks/resend forwards the raw body here). Svix signature is verified
  // in the handler over the exact bytes — see src/resend-webhook.ts.
  app.post("/internal/webhooks/resend", async (c) => {
    const raw = new Uint8Array(await c.req.arrayBuffer());
    const out = await handleResendWebhook(c.env, c.req.raw.headers, raw);
    return c.json(out.body, out.status as 200);
  });

  return app;
}

/** The caller's own roster address (lowercased), or null when unknown. Unlike
 *  resolveUserFromAddress there is NO info@ fallback: guarding "don't block yourself" must
 *  not accidentally forbid blocking the shared mailbox. */
async function ownAddressOf(c: Context<AppBindings>, userId: string): Promise<string | null> {
  try {
    const client = createServiceClient(c.env.SVC_IDENTITY, { service: "identity-roster", caller: SERVICE_NAME });
    const user = await client.get<identity.IdentityUser>(c.get("dubCtx"), `/users/${encodeURIComponent(userId)}`);
    return isCompanyAddress(user?.email) ? user.email.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Run a block-list mutation, emitting a success/failure audit record either way. The audit
 *  publish never masks the outcome (a publish error is logged, not thrown). */
async function auditedBlock(c: Context<AppBindings>, action: string, resourceId: string, fn: () => Promise<Response>): Promise<Response> {
  return audited(c, action, "mail_sender_block", resourceId, fn);
}

/** Run a personal-setting mutation, emitting a success/failure audit record either way. */
async function audited(c: Context<AppBindings>, action: string, resourceType: string, resourceId: string, fn: () => Promise<Response>): Promise<Response> {
  const ctx = c.get("dubCtx");
  const actorId = c.get("userId") ?? null;
  const emit = async (result: "success" | "failure", errorCode: string | null): Promise<void> => {
    try {
      await publishAudit(buildAuditEnv(c.env), {
        action,
        actorId,
        orgId: common.DUB_DEFAULT_ORG_ID,
        result,
        resourceType,
        resourceId: resourceId || "(invalid)",
        details: errorCode ? { errorCode } : null,
        requestId: ctx.requestId,
        occurredAt: nowIso(),
      });
    } catch (err) {
      consoleSink({
        level: "error",
        message: "mail-gateway: failed to publish personal-setting audit",
        service: SERVICE_NAME,
        requestId: ctx.requestId,
        fields: { error: err instanceof Error ? err.message : String(err) },
      });
    }
  };
  try {
    const res = await fn();
    await emit("success", null);
    return res;
  } catch (err) {
    await emit("failure", (err as { code?: string } | null)?.code ?? "MAIL_INTERNAL");
    throw err;
  }
}

/** Reject a send carrying attachments when the R2 bucket is not bound (feature off) —
 *  fail loud with a 503 rather than silently dropping the files after "sent". */
function assertAttachmentsSupported(c: Context<AppBindings>, req: mail.SendMailRequest): void {
  if (req.attachments && req.attachments.length > 0 && !c.env.R2_MAIL) {
    throw new DubError("MAIL_ATTACHMENTS_UNCONFIGURED", "attachment storage not configured", { status: 503 });
  }
}

/** Validate a thread-flags PATCH body: an object with any of starred/archived/trashed/purged/
 *  noReply as booleans (purged = 完全に削除, per-user permanent hide; never a physical delete;
 *  noReply = 返信不要, true stamps noReplyAt = now / false clears it).
 *  Rejects a non-object or a non-boolean flag (400). An empty {} is allowed (a no-op upsert
 *  that just returns the current state). */
function parseFlagsPatch(body: unknown): mail.MailThreadFlagsPatch {
  if (body === null || typeof body !== "object") {
    throw new DubError("MAIL_INVALID_REQUEST", "flags patch must be an object", { status: 400 });
  }
  const src = body as Record<string, unknown>;
  const out: mail.MailThreadFlagsPatch = {};
  for (const key of ["starred", "archived", "trashed", "purged", "noReply"] as const) {
    if (src[key] !== undefined) {
      if (typeof src[key] !== "boolean") {
        throw new DubError("MAIL_INVALID_REQUEST", `flag "${key}" must be a boolean`, { status: 400 });
      }
      out[key] = src[key] as boolean;
    }
  }
  return out;
}
