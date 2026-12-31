import { describe, it, expect } from "vitest";
import type { DbClient } from "@dub/db";
import { createApp } from "../src/app";
import { parseNotifyRequest } from "../src/validation";
import { ingest, withInboxPush, type IngestDeps } from "../src/ingest";
import { consumeEventQueue } from "../src/queue";
import { mappingToIngest } from "../src/queue";
import { EVENT_MAPPINGS } from "../src/mapping";
import { buildChatDmNotifyInput } from "../src/chat";
import { resolveEnabled, defaultEnabled } from "../src/preferences";
import { makeRecipientResolver } from "../src/recipients";
import { resolveAuditQueue } from "../src/outbox";
import {
  makeInAppAdapter,
  makeEmailAdapter,
  makeChatAdapter,
  makePushAdapter,
  type AdapterRegistry,
} from "../src/adapters";
import { unreadCount, upsertPreference, listPreferenceOverrides } from "../src/repo";
import { verifyWsTicket, DEV_WS_SECRET } from "../src/wsticket";
import type { InboxRealtimePublisher } from "../src/realtime";
import type { ChannelAdapter, DeliveryJob, IngestInput, NotifyRecipients } from "../src/types";
import {
  makeTestEnv,
  ctx,
  fakeIdentity,
  fakeEvent,
  fakeMail,
  fakeChat,
  fakePush,
  fakeBatch,
  envelope,
  fakeAuthzFetcher,
  NOTIF_MEMBER_KEYS,
  type TestEnvHandle,
  type RecordingMail,
  type RecordingChat,
  type RecordingPush,
} from "./helpers";

// A caller at the 編集 tier of the 通知 app: an ordinary member's keys plus
// app:notifications:edit, which POLICY_TABLE demands for PATCH /preferences.
const prefsEditorIdentity = () => fakeAuthzFetcher(() => [...NOTIF_MEMBER_KEYS, "app:notifications:edit"]);

// ---- core deps builder (bypasses Fetcher; injects fake ports) ----
function coreDeps(
  h: TestEnvHandle,
  opts: {
    identity?: ReturnType<typeof fakeIdentity>;
    event?: ReturnType<typeof fakeEvent>;
    mail?: RecordingMail;
    chat?: RecordingChat;
    push?: RecordingPush;
    adapters?: AdapterRegistry;
    maxAttempts?: number;
  } = {},
): IngestDeps {
  const c = ctx();
  const identity = opts.identity ?? fakeIdentity({});
  const event = opts.event ?? fakeEvent({});
  const resolver = makeRecipientResolver({ identity, event });
  const adapters: AdapterRegistry =
    opts.adapters ?? {
      in_app: makeInAppAdapter(h.db),
      email: makeEmailAdapter({ ...(opts.mail ? { mail: opts.mail } : {}), identity, ctx: c }),
      chat: makeChatAdapter({ ...(opts.chat ? { chat: opts.chat } : {}), ctx: c }),
      push: makePushAdapter({ ...(opts.push ? { push: opts.push } : {}), ctx: c }),
    };
  return {
    db: h.db,
    resolver,
    adapters,
    auditEnv: resolveAuditQueue(h.env),
    orgId: "org_devhub",
    ctx: c,
    ...(opts.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
  };
}

function baseInput(over: Partial<IngestInput> & Pick<IngestInput, "type" | "recipients">): IngestInput {
  return {
    title: "Title",
    body: "Body",
    priority: "normal",
    source: "api",
    actorId: null,
    requestId: "req_test",
    ...over,
  } as IngestInput;
}

async function deliveries(db: DbClient, notificationId: string) {
  return db.all<{ channel: string; status: string; attempts: number }>(
    `SELECT channel, status, attempts FROM notif_deliveries WHERE notification_id = ? ORDER BY channel`,
    notificationId,
  );
}

// ---------------------------------------------------------------------------

describe("ingest — recipients & dedup", () => {
  it("#1/#5 direct recipients deliver in_app -> inbox + unread-count", async () => {
    const h = makeTestEnv();
    const res = await ingest(coreDeps(h), baseInput({ type: "system.announcement", recipients: { userIds: ["u1"] }, channels: ["in_app"] }));
    expect(res.deduplicated).toBe(false);
    const rows = await deliveries(h.db, res.notificationId);
    // inbox => push policy: push rides along (skipped here only because no port is wired).
    expect(rows).toEqual([
      { channel: "in_app", status: "sent", attempts: 1 },
      { channel: "push", status: "skipped", attempts: 0 },
    ]);
    expect(await unreadCount(h.db, "u1")).toBe(1);
  });

  it("#2 roles + eventId expansion is unioned & de-duplicated", async () => {
    const h = makeTestEnv();
    const identity = fakeIdentity({ byRole: { admin: ["u1", "u2"] } });
    const event = fakeEvent({ ev1: ["u2", "u3"] });
    const recipients: NotifyRecipients = { roles: ["admin"], eventId: "ev1" };
    const res = await ingest(coreDeps(h, { identity, event }), baseInput({ type: "system.announcement", recipients, channels: ["in_app"] }));
    const rows = await h.db.all<{ user_id: string }>(
      `SELECT user_id FROM notif_deliveries WHERE notification_id = ? AND channel = 'in_app' ORDER BY user_id`,
      res.notificationId,
    );
    expect(rows.map((r) => r.user_id)).toEqual(["u1", "u2", "u3"]);
  });

  it("#3 empty recipients -> notification persisted, zero deliveries, no error", async () => {
    const h = makeTestEnv();
    const res = await ingest(coreDeps(h), baseInput({ type: "system.announcement", recipients: { userIds: [] } }));
    expect((await deliveries(h.db, res.notificationId)).length).toBe(0);
    const n = await h.db.first<{ id: string }>(`SELECT id FROM notif_notifications WHERE id = ?`, res.notificationId);
    expect(n).not.toBeNull();
  });

  it("#4 dedupKey re-ingest returns deduplicated:true with no double delivery", async () => {
    const h = makeTestEnv();
    const input = baseInput({ type: "system.announcement", recipients: { userIds: ["u1"] }, channels: ["in_app"], dedupKey: "k:1" });
    const first = await ingest(coreDeps(h), input);
    const second = await ingest(coreDeps(h), input);
    expect(second.deduplicated).toBe(true);
    expect(second.notificationId).toBe(first.notificationId);
    const count = await h.db.first<{ c: number }>(`SELECT COUNT(*) AS c FROM notif_notifications`);
    expect(count?.c).toBe(1);
    expect(await unreadCount(h.db, "u1")).toBe(1);
  });

  it("#16 correlation id (requestId) is persisted on the notification row", async () => {
    const h = makeTestEnv();
    const deps = coreDeps(h);
    const res = await ingest(deps, baseInput({ type: "system.announcement", recipients: { userIds: ["u1"] }, channels: ["in_app"], requestId: "req_corr_9" }));
    const row = await h.db.first<{ request_id: string }>(`SELECT request_id FROM notif_notifications WHERE id = ?`, res.notificationId);
    expect(row?.request_id).toBe("req_corr_9");
  });
});

describe("preferences", () => {
  it("#7 longest-match resolution: exact > prefix > * with override priority", () => {
    const now = new Date().toISOString();
    const overrides = [
      { user_id: "u1", type: "*", channel: "in_app" as const, enabled: 0, updated_at: now },
      { user_id: "u1", type: "task.", channel: "in_app" as const, enabled: 1, updated_at: now },
      { user_id: "u1", type: "task.assigned", channel: "in_app" as const, enabled: 0, updated_at: now },
    ];
    expect(resolveEnabled(overrides, "task.assigned", "in_app", "normal")).toBe(false); // exact wins
    expect(resolveEnabled(overrides, "task.created", "in_app", "normal")).toBe(true); // prefix wins
    expect(resolveEnabled(overrides, "event.created", "in_app", "normal")).toBe(false); // "*" wins
  });

  it("defaults: in_app on (chat.* off), email urgent-only, chat off, push on", () => {
    expect(defaultEnabled("task.created", "in_app", "normal")).toBe(true);
    expect(defaultEnabled("chat.message.created", "in_app", "normal")).toBe(false);
    expect(defaultEnabled("x.y", "email", "normal")).toBe(false);
    expect(defaultEnabled("x.y", "email", "urgent")).toBe(true);
    expect(defaultEnabled("x.y", "chat", "urgent")).toBe(false);
    expect(defaultEnabled("x.y", "push", "normal")).toBe(true);
  });

  it("T-1688: task.created / task.archived push default OFF, inbox ON; others unchanged; user override wins", () => {
    for (const t of ["task.created", "task.archived"]) {
      expect(defaultEnabled(t, "push", "normal")).toBe(false);
      expect(defaultEnabled(t, "in_app", "normal")).toBe(true);
    }
    for (const t of ["task.assigned", "task.status_changed", "task.due_soon", "event.created", "chat.mention"]) {
      expect(defaultEnabled(t, "push", "normal")).toBe(true);
    }
    const now = new Date().toISOString();
    const on = [{ user_id: "u1", type: "task.created", channel: "push" as const, enabled: 1, updated_at: now }];
    expect(resolveEnabled(on, "task.created", "push", "normal")).toBe(true); // user-set ON kept
    expect(resolveEnabled(on, "task.archived", "push", "normal")).toBe(false);
    const prefixOn = [{ user_id: "u1", type: "task.", channel: "push" as const, enabled: 1, updated_at: now }];
    expect(resolveEnabled(prefixOn, "task.archived", "push", "normal")).toBe(true);
    expect(resolveEnabled([], "task.created", "push", "normal")).toBe(false);
  });

  it("chat.mention / chat.dm are the deliberate chat.* in_app exception (default ON)", () => {
    expect(defaultEnabled("chat.mention", "in_app", "normal")).toBe(true);
    expect(defaultEnabled("chat.dm", "in_app", "normal")).toBe(true);
    // any other chat.* type stays off by default (unchanged behavior).
    expect(defaultEnabled("chat.channel.created", "in_app", "normal")).toBe(false);
  });

  it("#6 email override off -> email skipped, in_app still delivered", async () => {
    const h = makeTestEnv();
    await upsertPreference(h.db, "u1", "*", "email", false);
    const res = await ingest(
      coreDeps(h, { mail: fakeMail() }),
      baseInput({ type: "task.due_soon", recipients: { userIds: ["u1"] }, priority: "urgent", channels: ["in_app", "email"] }),
    );
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([
      { channel: "email", status: "skipped", attempts: 0 },
      { channel: "in_app", status: "sent", attempts: 1 },
      { channel: "push", status: "skipped", attempts: 0 },
    ]);
  });
});

describe("email adapter (stub swap)", () => {
  it("#14 calls mail port with idempotencyKey {nid}:{uid}:email and resolved address", async () => {
    const h = makeTestEnv();
    const identity = fakeIdentity({ emails: { u1: "u1@example.test" } });
    const mail = fakeMail();
    const res = await ingest(
      coreDeps(h, { identity, mail }),
      baseInput({ type: "task.due_soon", recipients: { userIds: ["u1"] }, priority: "urgent", channels: ["email"], title: "Due", body: "soon" }),
    );
    expect(mail.calls).toHaveLength(1);
    expect(mail.calls[0]!.idempotencyKey).toBe(`${res.notificationId}:u1:email`);
    expect(mail.calls[0]!.req).toMatchObject({ to: [{ email: "u1@example.test" }], subject: "Due", textBody: "soon" });
  });

  it("email channel with no wired mail port is skipped (P0 default)", async () => {
    const h = makeTestEnv();
    const res = await ingest(coreDeps(h), baseInput({ type: "x.y", recipients: { userIds: ["u1"] }, priority: "urgent", channels: ["email"] }));
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([{ channel: "email", status: "skipped", attempts: 0 }]);
  });
});

describe("chat adapter (stub swap)", () => {
  it("#14 wired chat port receives postSystemMessage {userId,title,body}; delivery sent", async () => {
    const h = makeTestEnv();
    await upsertPreference(h.db, "u1", "*", "chat", true); // chat default is off
    const chat = fakeChat();
    const res = await ingest(
      coreDeps(h, { chat }),
      baseInput({ type: "x.y", recipients: { userIds: ["u1"] }, channels: ["chat"], title: "Hey", body: "look" }),
    );
    expect(chat.calls).toEqual([{ userId: "u1", title: "Hey", body: "look" }]);
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([{ channel: "chat", status: "sent", attempts: 1 }]);
  });

  it("chat channel with no wired chat port is skipped (P0 default)", async () => {
    const h = makeTestEnv();
    await upsertPreference(h.db, "u1", "*", "chat", true);
    const res = await ingest(coreDeps(h), baseInput({ type: "x.y", recipients: { userIds: ["u1"] }, channels: ["chat"] }));
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([{ channel: "chat", status: "skipped", attempts: 0 }]);
  });
});

describe("push adapter (stub swap)", () => {
  it("#14 wired push port receives nested payload with notificationId + deepLink; delivery sent", async () => {
    const h = makeTestEnv();
    const push = fakePush(); // push default is on
    const res = await ingest(
      coreDeps(h, { push }),
      baseInput({
        type: "task.assigned",
        recipients: { userIds: ["u1"] },
        channels: ["push"],
        title: "Assigned",
        body: "to you",
        resourceType: "task",
        resourceId: "tsk_9",
      }),
    );
    // mo3 /internal/push/dispatch requires the nested payload; data carries the inbox id
    // (for tap-correlation) and the deep link derived from (resourceType, resourceId).
    expect(push.calls).toEqual([
      {
        userId: "u1",
        type: "task.assigned",
        notificationId: res.notificationId,
        title: "Assigned",
        body: "to you",
        data: { notificationId: res.notificationId, deepLink: "dub://tasks/tsk_9" },
      },
    ]);
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([{ channel: "push", status: "sent", attempts: 1 }]);
  });

  it("push deepLink falls back to inbox when the notification has no typed resource", async () => {
    const h = makeTestEnv();
    const push = fakePush();
    const res = await ingest(
      coreDeps(h, { push }),
      baseInput({ type: "system.announcement", recipients: { userIds: ["u1"] }, channels: ["push"], title: "Hi" }),
    );
    expect(push.calls[0]!.data).toEqual({ notificationId: res.notificationId, deepLink: "dub://inbox" });
  });

  it("push channel with no wired push port is skipped (P0 default)", async () => {
    const h = makeTestEnv();
    const res = await ingest(coreDeps(h), baseInput({ type: "x.y", recipients: { userIds: ["u1"] }, channels: ["push"] }));
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([{ channel: "push", status: "skipped", attempts: 0 }]);
  });
});

describe("inbox => push policy (in_app targets also push)", () => {
  async function pushRow(db: DbClient, notificationId: string) {
    return db.first<{ status: string; detail: string | null }>(
      `SELECT status, last_error AS detail FROM notif_deliveries WHERE notification_id = ? AND channel = 'push'`,
      notificationId,
    );
  }

  it("withInboxPush adds push only when in_app is present and push is absent", () => {
    expect(withInboxPush(["in_app"])).toEqual(["in_app", "push"]);
    expect(withInboxPush(["in_app", "email"])).toEqual(["in_app", "email", "push"]);
    expect(withInboxPush(["in_app", "push"])).toEqual(["in_app", "push"]);
    expect(withInboxPush(["email"])).toEqual(["email"]);
    expect(withInboxPush(["push"])).toEqual(["push"]);
  });

  it("channels: in_app only -> push is also dispatched (default on)", async () => {
    const h = makeTestEnv();
    const push = fakePush();
    const res = await ingest(
      coreDeps(h, { push }),
      baseInput({ type: "task.assigned", recipients: { userIds: ["u1", "u2"] }, channels: ["in_app"], title: "Assigned" }),
    );
    expect(push.calls.map((c) => c.userId).sort()).toEqual(["u1", "u2"]);
    expect(push.calls[0]!.notificationId).toBe(res.notificationId);
    expect(await pushRow(h.db, res.notificationId)).toMatchObject({ status: "sent" });
    expect(await unreadCount(h.db, "u1")).toBe(1);
  });

  it("user turned push off -> push skipped as preference_off, inbox still delivered", async () => {
    const h = makeTestEnv();
    await upsertPreference(h.db, "u1", "task.", "push", false);
    const push = fakePush();
    const res = await ingest(
      coreDeps(h, { push }),
      baseInput({ type: "task.assigned", recipients: { userIds: ["u1"] }, channels: ["in_app"] }),
    );
    expect(push.calls).toEqual([]);
    expect(await pushRow(h.db, res.notificationId)).toEqual({ status: "skipped", detail: "preference_off" });
    expect(await unreadCount(h.db, "u1")).toBe(1);
  });

  it("forced-in_app type (release): inbox forced even if in_app off, but push obeys prefs", async () => {
    const h = makeTestEnv();
    await upsertPreference(h.db, "u1", "*", "in_app", false);
    await upsertPreference(h.db, "u1", "release", "push", false);
    const push = fakePush();
    const res = await ingest(
      coreDeps(h, { push }),
      baseInput({ type: "release", recipients: { userIds: ["u1", "u2"] }, channels: ["in_app"] }),
    );
    // u1: inbox forced, push off by pref. u2: defaults -> inbox + push.
    expect(await unreadCount(h.db, "u1")).toBe(1);
    expect(await unreadCount(h.db, "u2")).toBe(1);
    expect(push.calls.map((c) => c.userId)).toEqual(["u2"]);
    const u1Push = await h.db.first<{ status: string; detail: string | null }>(
      `SELECT status, last_error AS detail FROM notif_deliveries WHERE notification_id = ? AND channel = 'push' AND user_id = 'u1'`,
      res.notificationId,
    );
    expect(u1Push).toEqual({ status: "skipped", detail: "preference_off" });
  });

  it("push-only / email-only targets are untouched (no in_app -> no implicit push)", async () => {
    const h = makeTestEnv();
    const push = fakePush();
    const res = await ingest(
      coreDeps(h, { push, mail: fakeMail() }),
      baseInput({ type: "task.due_soon", recipients: { userIds: ["u1"] }, priority: "urgent", channels: ["email"] }),
    );
    expect(push.calls).toEqual([]);
    expect((await deliveries(h.db, res.notificationId)).map((r) => r.channel)).toEqual(["email"]);
  });
});

describe("delivery runner failure", () => {
  it("#13 adapter throws -> retried to the cap, failed, one delivery-failed audit", async () => {
    const h = makeTestEnv();
    const failing: ChannelAdapter = {
      channel: "in_app",
      async deliver(_job: DeliveryJob) {
        throw new Error("boom");
      },
    };
    const adapters: AdapterRegistry = {
      in_app: failing,
      email: makeEmailAdapter({ identity: fakeIdentity({}), ctx: ctx() }),
      chat: makeChatAdapter({ ctx: ctx() }),
      push: makePushAdapter({ ctx: ctx() }),
    };
    const res = await ingest(
      coreDeps(h, { adapters, maxAttempts: 3 }),
      baseInput({ type: "system.announcement", recipients: { userIds: ["u1"] }, channels: ["in_app"] }),
    );
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([
      { channel: "in_app", status: "failed", attempts: 3 },
      { channel: "push", status: "skipped", attempts: 0 },
    ]);
    expect(h.audit.sends).toHaveLength(1);
    expect(h.audit.sends[0]!.payload.action).toBe("notif.delivery.failed");
    expect(h.audit.sends[0]!.payload.result).toBe("failure");
  });

  it("#13 real-wired chat port that throws is retried to the cap, failed + one audit", async () => {
    // Proves the failure lane through a REAL adapter (not a hand-rolled one): a throwing
    // downstream port propagates through makeChatAdapter into runDelivery's retry/audit.
    const h = makeTestEnv();
    await upsertPreference(h.db, "u1", "*", "chat", true); // chat default is off
    const chat = fakeChat("throw");
    const res = await ingest(
      coreDeps(h, { chat, maxAttempts: 3 }),
      baseInput({ type: "x.y", recipients: { userIds: ["u1"] }, channels: ["chat"], title: "Hey", body: "look" }),
    );
    expect(chat.calls).toHaveLength(3); // one call per attempt up to the cap
    const rows = await deliveries(h.db, res.notificationId);
    expect(rows).toEqual([{ channel: "chat", status: "failed", attempts: 3 }]);
    expect(h.audit.sends).toHaveLength(1);
    expect(h.audit.sends[0]!.payload.action).toBe("notif.delivery.failed");
    expect(h.audit.sends[0]!.payload.result).toBe("failure");
  });
});

describe("lane-A mapping", () => {
  it("#10 task.assigned maps to correct type/recipient/content", () => {
    const rule = EVENT_MAPPINGS["task.assigned"]!;
    const env = envelope("task.assigned", { taskId: "task_1", eventId: "ev_1", assigneeId: "u9" });
    const input = mappingToIngest(rule, env);
    expect(input.type).toBe("task.assigned");
    expect(input.recipients).toEqual({ userIds: ["u9"] });
    expect(input.resourceId).toBe("task_1");
    expect(input.channels).toEqual(["in_app", "email"]);
  });

  it("T-1872 task.due_soon body carries the task name, JST due date and a link", () => {
    const rule = EVENT_MAPPINGS["task.due_soon"]!;
    const env = envelope("task.due_soon", { taskId: "task_1", eventId: "ev_1", title: "運営スタッフ確保", dueAt: "2027-01-01T00:00:00.000Z" });
    const input = mappingToIngest(rule, env);
    expect(input.title).toBe("Task due soon: 運営スタッフ確保");
    expect(input.body).toBe(
      "Task: 運営スタッフ確保\nDue: 2027-01-01 09:00 JST\nOpen: https://dub-fe2-app-shell.developershub-site.workers.dev/events/ev_1/tasks/task_1",
    );
  });

  it("T-1872 task.due_soon without title/eventId (old queued event) still has due + link", () => {
    const rule = EVENT_MAPPINGS["task.due_soon"]!;
    const env = envelope("task.due_soon", { taskId: "task_1", dueAt: "2026-12-31T15:30:00Z" });
    const input = mappingToIngest(rule, env);
    expect(input.title).toBe("Task due soon");
    expect(input.body).toBe("Due: 2027-01-01 00:30 JST\nOpen: https://dub-fe2-app-shell.developershub-site.workers.dev/me/tasks");
  });

  it("T-1872 other task.* titles include the task name", () => {
    const base = { taskId: "task_1", eventId: "ev_1", title: "会場" };
    expect(mappingToIngest(EVENT_MAPPINGS["task.created"]!, envelope("task.created", base)).title).toBe("New task created: 会場");
    expect(mappingToIngest(EVENT_MAPPINGS["task.archived"]!, envelope("task.archived", base)).title).toBe("Task archived: 会場");
    expect(
      mappingToIngest(EVENT_MAPPINGS["task.status_changed"]!, envelope("task.status_changed", { ...base, previousStatus: "todo", status: "done" })).title,
    ).toBe("Task status: done: 会場");
  });

  it("task.archived uses the renamed event name (no task.deleted)", () => {
    expect(EVENT_MAPPINGS["task.archived"]).toBeDefined();
    expect((EVENT_MAPPINGS as Record<string, unknown>)["task.deleted"]).toBeUndefined();
  });

  it("chat.message.created with mentions -> in_app notification to the mentioned users", () => {
    const rule = EVENT_MAPPINGS["chat.message.created"]!;
    const env = envelope("chat.message.created", { channelId: "chan_1", messageId: "msg_1", authorId: "u_author", mentions: ["u_a", "u_b"] });
    const input = mappingToIngest(rule, env);
    expect(input.type).toBe("chat.mention");
    expect(input.recipients).toEqual({ userIds: ["u_a", "u_b"] });
    expect(input.channels).toEqual(["in_app"]);
    expect(input.resourceType).toBe("channel");
    expect(input.resourceId).toBe("chan_1");
  });

  it("chat.message.created with no mentions -> empty recipients (a legitimate no-op, no bell)", () => {
    const rule = EVENT_MAPPINGS["chat.message.created"]!;
    const env = envelope("chat.message.created", { channelId: "chan_1", messageId: "msg_2", authorId: "u_author" });
    const input = mappingToIngest(rule, env);
    expect(input.recipients).toEqual({});
  });

  it("chat.message.created isDm -> buildChatDmNotifyInput notifies the other DM member(s)", () => {
    const env = envelope("chat.message.created", {
      channelId: "chan_dm_1",
      messageId: "msg_dm_1",
      authorId: "u_author",
      isDm: true,
      dmRecipientIds: ["u_author", "u_other"], // author included on the wire; must be excluded
    });
    const input = buildChatDmNotifyInput(env as Parameters<typeof buildChatDmNotifyInput>[0]);
    expect(input).not.toBeNull();
    expect(input!.type).toBe("chat.dm");
    expect(input!.recipients).toEqual({ userIds: ["u_other"] });
    expect(input!.channels).toEqual(["in_app"]);
    expect(input!.resourceType).toBe("channel");
    expect(input!.resourceId).toBe("chan_dm_1");
    expect(input!.dedupKey).toBe("chat.dm:msg_dm_1");
  });

  it("chat.message.created not a DM -> buildChatDmNotifyInput is a no-op (null)", () => {
    const env = envelope("chat.message.created", { channelId: "chan_1", messageId: "msg_3", authorId: "u_author" });
    expect(buildChatDmNotifyInput(env as Parameters<typeof buildChatDmNotifyInput>[0])).toBeNull();
  });

  it("chat.message.created isDm with no other member -> buildChatDmNotifyInput is a no-op (null)", () => {
    const env = envelope("chat.message.created", {
      channelId: "chan_dm_2",
      messageId: "msg_dm_2",
      authorId: "u_author",
      isDm: true,
      dmRecipientIds: ["u_author"],
    });
    expect(buildChatDmNotifyInput(env as Parameters<typeof buildChatDmNotifyInput>[0])).toBeNull();
  });

  it("public.inquiry.received propagates name/email/message into content body", () => {
    const rule = EVENT_MAPPINGS["public.inquiry.received"]!;
    const env = envelope("public.inquiry.received", { kind: "sponsor", name: "Bob", email: "bob@example.com", message: "We would like to sponsor." });
    const input = mappingToIngest(rule, env);
    expect(input.type).toBe("public.inquiry.received");
    expect(input.title).toBe("New inquiry: sponsor");
    expect(input.body).toContain("Bob");
    expect(input.body).toContain("bob@example.com");
    expect(input.body).toContain("We would like to sponsor.");
    expect(input.resourceType).toBe("inquiry");
  });
});

describe("queue consumer (lanes A/B + idempotency)", () => {
  it("#11 notification.requested is equivalent to lane C direct ingest", async () => {
    const h = makeTestEnv();
    const env = envelope("notification.requested", { type: "system.announcement", recipientIds: ["u1", "u2"], title: "Hi", body: "yo" }, { requestId: "req_evt_x" });
    const { batch, messages } = fakeBatch([env]);
    await consumeEventQueue(batch, h.env);
    expect(messages[0]!.acked).toBe(true);
    expect(await unreadCount(h.db, "u1")).toBe(1);
    expect(await unreadCount(h.db, "u2")).toBe(1);
  });

  it("#12 same envelope.id redelivery is deduplicated (no double inbox)", async () => {
    const h = makeTestEnv();
    const env = envelope("notification.requested", { type: "system.announcement", recipientIds: ["u1"], title: "Hi", body: "yo" }, { id: "evt_fixed_1" });
    await consumeEventQueue(fakeBatch([env]).batch, h.env);
    await consumeEventQueue(fakeBatch([env]).batch, h.env);
    expect(await unreadCount(h.db, "u1")).toBe(1);
  });

  it("#16 queue path propagates envelope.requestId to the notification row", async () => {
    const h = makeTestEnv();
    const env = envelope("notification.requested", { type: "system.announcement", recipientIds: ["u1"], title: "Hi", body: "yo" }, { requestId: "req_from_env" });
    await consumeEventQueue(fakeBatch([env]).batch, h.env);
    const row = await h.db.first<{ request_id: string }>(`SELECT request_id FROM notif_notifications LIMIT 1`);
    expect(row?.request_id).toBe("req_from_env");
  });

  it("chat.message.created isDm lands an in-app inbox notification for the other member (default-on)", async () => {
    const h = makeTestEnv();
    const env = envelope("chat.message.created", {
      channelId: "chan_dm_e2e",
      messageId: "msg_dm_e2e",
      authorId: "u_author",
      isDm: true,
      dmRecipientIds: ["u_author", "u_other"],
    });
    const { batch, messages } = fakeBatch([env]);
    await consumeEventQueue(batch, h.env);
    expect(messages[0]!.acked).toBe(true);
    expect(await unreadCount(h.db, "u_other")).toBe(1);
    expect(await unreadCount(h.db, "u_author")).toBe(0);
  });

  it("chat.message.created with BOTH mentions and isDm raises two independent notifications off one event", async () => {
    const h = makeTestEnv();
    const env = envelope("chat.message.created", {
      channelId: "chan_dm_both",
      messageId: "msg_both",
      authorId: "u_author",
      mentions: ["u_mentioned"],
      isDm: true,
      dmRecipientIds: ["u_author", "u_dm_other"],
    });
    await consumeEventQueue(fakeBatch([env]).batch, h.env);
    expect(await unreadCount(h.db, "u_mentioned")).toBe(1); // chat.mention
    expect(await unreadCount(h.db, "u_dm_other")).toBe(1); // chat.dm
  });

  it("chat.message.created plain channel message (no mentions/dm) rings nobody's bell", async () => {
    const h = makeTestEnv();
    const env = envelope("chat.message.created", { channelId: "chan_plain", messageId: "msg_plain", authorId: "u_author" });
    const { batch, messages } = fakeBatch([env]);
    await consumeEventQueue(batch, h.env);
    expect(messages[0]!.acked).toBe(true);
    expect(await unreadCount(h.db, "u_author")).toBe(0);
  });
});

// ---------------------------------------------------------------------------

describe("parseNotifyRequest — recipientRoles", () => {
  const base = { type: "usage.threshold_breached", title: "t", body: "b" };

  it("accepts recipientRoles and keeps recipientIds (union)", () => {
    const out = parseNotifyRequest({ ...base, recipientIds: ["u1"], recipientRoles: ["role_sys_admin"] });
    expect(out.recipientIds).toEqual(["u1"]);
    expect(out.recipientRoles).toEqual(["role_sys_admin"]);
  });

  it("allows empty recipientIds when recipientRoles is non-empty", () => {
    const out = parseNotifyRequest({ ...base, recipientIds: [], recipientRoles: ["role_sys_admin"] });
    expect(out.recipientIds).toEqual([]);
    expect(out.recipientRoles).toEqual(["role_sys_admin"]);
  });

  it("omits recipientRoles from output when absent", () => {
    const out = parseNotifyRequest({ ...base, recipientIds: ["u1"] });
    expect(out.recipientRoles).toBeUndefined();
  });

  it("rejects when both recipientIds and recipientRoles are empty", () => {
    expect(() => parseNotifyRequest({ ...base, recipientIds: [], recipientRoles: [] })).toThrow();
    expect(() => parseNotifyRequest({ ...base, recipientIds: [] })).toThrow();
  });

  it("rejects a non-string-array recipientRoles", () => {
    expect(() => parseNotifyRequest({ ...base, recipientIds: ["u1"], recipientRoles: [1, 2] })).toThrow();
  });
});

describe("HTTP app", () => {
  const app = createApp();

  function req(path: string, init: RequestInit, env: TestEnvHandle) {
    return app.request(path, init, env.env as unknown as Record<string, unknown>);
  }
  const internalPost = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json", "x-dub-internal": "1" },
    body: JSON.stringify(body),
  });

  it("#1 POST /notify -> 202 then GET /inbox + unread-count reflect it", async () => {
    const h = makeTestEnv();
    const res = await req("/notify", internalPost({ type: "system.announcement", recipientIds: ["u1"], title: "Hi", body: "there", channels: ["in_app"] }), h);
    expect(res.status).toBe(202);
    const posted = (await res.json()) as { notificationId: string; deduplicated: boolean };
    expect(posted.deduplicated).toBe(false);

    const inbox = await req("/inbox", { headers: { "x-dub-user-id": "u1" } }, h);
    expect(inbox.status).toBe(200);
    const page = (await inbox.json()) as { items: { id: string }[]; nextCursor: string | null };
    expect(page.items).toHaveLength(1);

    const uc = await req("/inbox/unread-count", { headers: { "x-dub-user-id": "u1" } }, h);
    expect((await uc.json()) as { count: number }).toEqual({ count: 1 });
  });

  // A fake SVC_IDENTITY that answers GET /internal/users?roleKey= with fixed members,
  // so the /notify role fan-out expands to real inbox rows end-to-end.
  function roleIdentity(byRole: Record<string, string[]>) {
    return {
      async fetch(req: Request): Promise<Response> {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/internal/users")) {
          const roleKey = url.searchParams.get("roleKey") ?? "";
          const items = (byRole[roleKey] ?? []).map((id) => ({ id }));
          return new Response(JSON.stringify({ items, nextCursor: null }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    } as unknown as import("@cloudflare/workers-types").Fetcher;
  }

  it("POST /notify with recipientRoles fans out to role members' inboxes (union with ids)", async () => {
    const h = makeTestEnv({ SVC_IDENTITY: roleIdentity({ role_sys_admin: ["u_admin"], role_sys_maintainer: ["u_maint"] }) });
    const res = await req(
      "/notify",
      internalPost({ type: "usage.threshold_breached", recipientIds: ["u_direct"], recipientRoles: ["role_sys_admin", "role_sys_maintainer"], title: "枠超過", body: "warn", channels: ["in_app"] }),
      h,
    );
    expect(res.status).toBe(202);
    expect(await unreadCount(h.db, "u_admin")).toBe(1);
    expect(await unreadCount(h.db, "u_maint")).toBe(1);
    expect(await unreadCount(h.db, "u_direct")).toBe(1); // ids union with roles
  });

  it("POST /notify with only recipientRoles (empty ids) still delivers", async () => {
    const h = makeTestEnv({ SVC_IDENTITY: roleIdentity({ role_sys_admin: ["u_admin"] }) });
    const res = await req(
      "/notify",
      internalPost({ type: "usage.threshold_breached", recipientIds: [], recipientRoles: ["role_sys_admin"], title: "枠超過", body: "warn", channels: ["in_app"] }),
      h,
    );
    expect(res.status).toBe(202);
    expect(await unreadCount(h.db, "u_admin")).toBe(1);
  });

  it("POST /notify with empty ids AND no roles -> 400 NOTIF_VALIDATION_FAILED", async () => {
    const h = makeTestEnv();
    const res = await req("/notify", internalPost({ type: "x.y", recipientIds: [], title: "t", body: "b" }), h);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOTIF_VALIDATION_FAILED");
  });

  it("GAP-2: routes are also served under the '/notifications' gateway segment", async () => {
    // The api-gateway forwards its "/notifications/*" segment verbatim (transparent proxy,
    // no strip), so the real service must answer that prefix — not only bare "/inbox".
    // Regression guard for the prod 通知ダイアログ "Couldn't load" (external
    // /api/v1/notifications/inbox 404'd because the service only mounted at /inbox).
    const h = makeTestEnv();
    const res = await req("/notifications/notify", internalPost({ type: "system.announcement", recipientIds: ["u1"], title: "Hi", body: "there", channels: ["in_app"] }), h);
    expect(res.status).toBe(202);

    const inbox = await req("/notifications/inbox", { headers: { "x-dub-user-id": "u1" } }, h);
    expect(inbox.status).toBe(200);
    const page = (await inbox.json()) as { items: { id: string }[] };
    expect(page.items).toHaveLength(1);

    const uc = await req("/notifications/inbox/unread-count", { headers: { "x-dub-user-id": "u1" } }, h);
    expect((await uc.json()) as { count: number }).toEqual({ count: 1 });

    const prefs = await req("/notifications/preferences", { headers: { "x-dub-user-id": "u1" } }, h);
    expect(prefs.status).toBe(200);
  });

  it("#15 POST /notify without x-dub-internal -> 403 FORBIDDEN", async () => {
    const h = makeTestEnv();
    const res = await req("/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "x.y", recipientIds: ["u1"], title: "Hi", body: "b" }),
    }, h);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
  });

  it("validation: bad payload -> 400 NOTIF_VALIDATION_FAILED", async () => {
    const h = makeTestEnv();
    const res = await req("/notify", internalPost({ type: "", recipientIds: "nope", title: "", body: 1 }), h);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOTIF_VALIDATION_FAILED");
  });

  it("#8 read / read-all / re-read are idempotent", async () => {
    const h = makeTestEnv();
    await req("/notify", internalPost({ type: "system.announcement", recipientIds: ["u1"], title: "a", body: "b", channels: ["in_app"] }), h);
    await req("/notify", internalPost({ type: "system.announcement", recipientIds: ["u1"], title: "c", body: "d", channels: ["in_app"] }), h);
    const page = (await (await req("/inbox", { headers: { "x-dub-user-id": "u1" } }, h)).json()) as { items: { id: string }[] };
    const firstId = page.items[0]!.id;

    const r1 = await req(`/inbox/${firstId}/read`, { method: "PATCH", headers: { "x-dub-user-id": "u1" } }, h);
    expect(r1.status).toBe(200);
    expect(await unreadCount(h.db, "u1")).toBe(1);
    // re-read same item: still 200, count unchanged
    await req(`/inbox/${firstId}/read`, { method: "PATCH", headers: { "x-dub-user-id": "u1" } }, h);
    expect(await unreadCount(h.db, "u1")).toBe(1);

    const ra = await req("/inbox/read-all", { method: "POST", headers: { "content-type": "application/json", "x-dub-user-id": "u1" }, body: "{}" }, h);
    expect(((await ra.json()) as { updated: number }).updated).toBe(1);
    expect(await unreadCount(h.db, "u1")).toBe(0);
  });

  it("PATCH /inbox/:id/unread restores a read row to unread (idempotent; unread-count reflects it)", async () => {
    const h = makeTestEnv();
    await req("/notify", internalPost({ type: "system.announcement", recipientIds: ["u1"], title: "a", body: "b", channels: ["in_app"] }), h);
    const page = (await (await req("/inbox", { headers: { "x-dub-user-id": "u1" } }, h)).json()) as { items: { id: string }[] };
    const id = page.items[0]!.id;

    await req(`/inbox/${id}/read`, { method: "PATCH", headers: { "x-dub-user-id": "u1" } }, h);
    expect(await unreadCount(h.db, "u1")).toBe(0);

    const un = await req(`/inbox/${id}/unread`, { method: "PATCH", headers: { "x-dub-user-id": "u1" } }, h);
    expect(un.status).toBe(200);
    expect(await unreadCount(h.db, "u1")).toBe(1);
    // idempotent: re-marking unread keeps it unread
    await req(`/inbox/${id}/unread`, { method: "PATCH", headers: { "x-dub-user-id": "u1" } }, h);
    expect(await unreadCount(h.db, "u1")).toBe(1);

    // another user cannot flip someone else's row -> 404
    const forbidden = await req(`/inbox/${id}/unread`, { method: "PATCH", headers: { "x-dub-user-id": "u2" } }, h);
    expect(forbidden.status).toBe(404);
  });

  it("#9 reading another user's inbox item -> 404 NOTIF_INBOX_ITEM_NOT_FOUND", async () => {
    const h = makeTestEnv();
    await req("/notify", internalPost({ type: "system.announcement", recipientIds: ["u1"], title: "a", body: "b", channels: ["in_app"] }), h);
    const page = (await (await req("/inbox", { headers: { "x-dub-user-id": "u1" } }, h)).json()) as { items: { id: string }[] };
    const id = page.items[0]!.id;
    const res = await req(`/inbox/${id}/read`, { method: "PATCH", headers: { "x-dub-user-id": "u2" } }, h);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOTIF_INBOX_ITEM_NOT_FOUND");
  });

  // PATCH /preferences sits at the 編集 tier of the 通知 app in POLICY_TABLE, so the caller
  // needs app:notifications:edit on top of notif:prefs:self; the default test caller is a
  // 閲覧-tier member and is refused (see the dedicated 403 case below).
  it("preferences: PATCH stores overrides & GET returns merged view", async () => {
    const h = makeTestEnv({ SVC_IDENTITY: prefsEditorIdentity() });
    const patch = await req("/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-dub-user-id": "u1" },
      body: JSON.stringify({ entries: [{ type: "task.assigned", channels: ["in_app"] }] }),
    }, h);
    expect(patch.status).toBe(200);
    // in_app default is on, so { task.assigned: [in_app] } equals default for in_app;
    // push default on but omitted -> override push=off is stored.
    const overrides = await listPreferenceOverrides(h.db, "u1");
    const pushOff = overrides.find((o) => o.type === "task.assigned" && o.channel === "push");
    expect(pushOff?.enabled).toBe(0);

    const get = await req("/preferences", { headers: { "x-dub-user-id": "u1" } }, h);
    const body = (await get.json()) as { userId: string; entries: { type: string; channels: string[] }[] };
    expect(body.userId).toBe("u1");
    const entry = body.entries.find((e) => e.type === "task.assigned");
    expect(entry?.channels).toContain("in_app");
    expect(entry?.channels).not.toContain("push");
  });

  it("preferences: invalid type pattern -> 400 NOTIF_UNKNOWN_TYPE_PATTERN", async () => {
    const h = makeTestEnv({ SVC_IDENTITY: prefsEditorIdentity() });
    const res = await req("/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-dub-user-id": "u1" },
      body: JSON.stringify({ entries: [{ type: "TASK..bad*", channels: ["in_app"] }] }),
    }, h);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOTIF_UNKNOWN_TYPE_PATTERN");
  });

  // The 編集-tier gate on PATCH /preferences, from the other side: a 閲覧-tier member can
  // READ its own preferences but not write them. This is the ロール管理 tier being
  // authoritative server-side — before POLICY_TABLE the route was requireAuth-only, so any
  // signed-in user could write regardless of the tier an admin had set.
  it("preferences: a 閲覧-tier member can GET but not PATCH its own preferences", async () => {
    const h = makeTestEnv();
    const get = await req("/preferences", { headers: { "x-dub-user-id": "u1" } }, h);
    expect(get.status).toBe(200);

    const patch = await req("/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-dub-user-id": "u1" },
      body: JSON.stringify({ entries: [{ type: "task.assigned", channels: ["in_app"] }] }),
    }, h);
    expect(patch.status).toBe(403);
  });

  it("unauthenticated inbox access -> 401", async () => {
    const h = makeTestEnv();
    const res = await req("/inbox", { headers: {} }, h);
    expect(res.status).toBe(401);
  });
});

// The free-tier transport landing route: freeq-drain POSTs each due evt.notification
// outbox row here. It runs the SAME lane-A mapping / lane-B request handlers +
// envelope.id idempotency as the Queue path, so a domain event becomes an inbox
// notification with no Cloudflare Queue. This is the piece that connects producers'
// evt.notification outbox rows to the notification inbox (chat @mention, etc.).
describe("POST /internal/events-async (free-tier domain-event landing route)", () => {
  const app = createApp();
  const req = (path: string, init: RequestInit, env: TestEnvHandle) =>
    app.request(path, init, env.env as unknown as Record<string, unknown>);
  const internalPost = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json", "x-dub-internal": "1" },
    body: JSON.stringify(body),
  });
  const countNotifications = (h: TestEnvHandle) =>
    h.db.first<{ c: number }>(`SELECT COUNT(*) AS c FROM notif_notifications`).then((r) => r?.c ?? 0);

  it("delivers a mapped event end-to-end -> notif_notifications row + in_app inbox item", async () => {
    const h = makeTestEnv();
    // task.assigned maps to recipients { userIds: [assigneeId] } (no external resolver call).
    const env = envelope("task.assigned", { taskId: "task_1", eventId: "ev_1", assigneeId: "u9" }, { id: "evt_ea_1" });
    const res = await req("/internal/events-async", internalPost(env), h);
    expect(res.status).toBe(202);
    expect((await res.json()) as { ok: boolean }).toEqual({ ok: true });

    expect(await countNotifications(h)).toBe(1);
    const del = await h.db.all<{ user_id: string; channel: string }>(
      `SELECT user_id, channel FROM notif_deliveries WHERE channel = 'in_app'`,
    );
    expect(del).toEqual([{ user_id: "u9", channel: "in_app" }]);

    const inbox = await req("/inbox", { headers: { "x-dub-user-id": "u9" } }, h);
    const page = (await inbox.json()) as { items: { type: string }[] };
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.type).toBe("task.assigned");
  });

  it("is idempotent by envelope.id: re-delivering the same envelope creates no duplicate", async () => {
    const h = makeTestEnv();
    const env = envelope("task.assigned", { taskId: "t2", eventId: "e2", assigneeId: "u1" }, { id: "evt_ea_dup" });
    const first = await req("/internal/events-async", internalPost(env), h);
    expect(first.status).toBe(202);
    const second = await req("/internal/events-async", internalPost(env), h);
    expect(second.status).toBe(202);
    expect(await countNotifications(h)).toBe(1); // second delivery deduped on envelope.id
  });

  it("acks an unknown event name as a 202 no-op (forward-compat, no notification)", async () => {
    const h = makeTestEnv();
    const env = envelope("task.dependency_changed", { taskId: "t3" }, { id: "evt_ea_unknown" });
    const res = await req("/internal/events-async", internalPost(env), h);
    expect(res.status).toBe(202);
    expect(await countNotifications(h)).toBe(0); // no mapping/handler -> no-op
  });

  it("without x-dub-internal -> 403 FORBIDDEN", async () => {
    const h = makeTestEnv();
    const env = envelope("task.assigned", { taskId: "t4", eventId: "e4", assigneeId: "u1" }, { id: "evt_ea_403" });
    const res = await req(
      "/internal/events-async",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(env) },
      h,
    );
    expect(res.status).toBe(403);
  });

  it("a malformed envelope (no name/id) -> validation error, no notification", async () => {
    const h = makeTestEnv();
    const res = await req("/internal/events-async", internalPost({ payload: {} }), h);
    expect(res.status).toBe(400);
    expect(await countNotifications(h)).toBe(0);
  });

  it("GET /inbox/ws-ticket returns a user-scoped, verifiable ticket + doUrl", async () => {
    const h = makeTestEnv({
      NOTIF_RT_DO_URL_BASE: "wss://dub-notification-service-staging.example.workers.dev/ws/:id",
    } as Partial<import("../src/env").Env>);
    const res = await req("/inbox/ws-ticket", { headers: { "x-dub-user-id": "u1" } }, h);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ticket: string; doUrl: string; expEpochMs: number };
    expect(body.doUrl).toBe("wss://dub-notification-service-staging.example.workers.dev/ws/u1");
    expect(body.expEpochMs).toBeGreaterThan(Date.now());
    // The DO would verify with the same secret; claims bind to the authenticated user.
    const claims = await verifyWsTicket(DEV_WS_SECRET, body.ticket);
    expect(claims?.userId).toBe("u1");
  });

  it("GET /inbox/ws-ticket requires auth (no x-dub-user-id -> 401)", async () => {
    const h = makeTestEnv();
    const res = await req("/inbox/ws-ticket", {}, h);
    expect(res.status).toBe(401);
  });
});

describe("ingest realtime push", () => {
  function recordingRealtime(): { rt: InboxRealtimePublisher; pushed: string[] } {
    const pushed: string[] = [];
    return {
      pushed,
      rt: {
        async pushInboxChanged(userId: string) {
          pushed.push(userId);
        },
      },
    };
  }

  it("signals each recipient that received an in_app row", async () => {
    const h = makeTestEnv();
    const { rt, pushed } = recordingRealtime();
    await ingest(
      { ...coreDeps(h), realtime: rt },
      baseInput({ type: "system.announcement", recipients: { userIds: ["u1", "u2"] }, channels: ["in_app"] }),
    );
    expect(pushed.sort()).toEqual(["u1", "u2"]);
  });

  it("does not signal when there are no recipients", async () => {
    const h = makeTestEnv();
    const { rt, pushed } = recordingRealtime();
    await ingest(
      { ...coreDeps(h), realtime: rt },
      baseInput({ type: "system.announcement", recipients: { userIds: [] }, channels: ["in_app"] }),
    );
    expect(pushed).toEqual([]);
  });

  it("does not signal for an email-only notification (no in_app row)", async () => {
    const h = makeTestEnv();
    const { rt, pushed } = recordingRealtime();
    await ingest(
      { ...coreDeps(h), realtime: rt },
      baseInput({ type: "x.y", recipients: { userIds: ["u1"] }, channels: ["email"] }),
    );
    expect(pushed).toEqual([]);
  });
});
