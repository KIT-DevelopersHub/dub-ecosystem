// Slack bot アプリ (src/slack-bots.ts): CRUD + 今送る against an in-memory SQLite built from the real
// migrations and a fake Slack client, plus the HTTP routes and their app:slackbot:* gate.
import { beforeEach, describe, expect, it } from "vitest";
import { type SlackClient, SlackApiError } from "@dub/slack-import";
import type { identity, slackBot } from "@dub/types";
import { SlackBots, type SlackBotsDeps } from "../src/slack-bots";
import { makeImportD1 } from "./import-d1";
import { call, createApp, fakeAuthz, FakeEventClient, makeDeps } from "./harness";

const ADMIN = "usr_admin";
const BOT_KEYS: identity.PermissionKey[] = ["app:slackbot:view", "app:slackbot:edit", "event:read"];
const EV = "event_1";

class FakeSlack {
  posts: Array<{ channel: string; text: string; username?: string }> = [];
  joins: string[] = [];
  failPost: string[] = [];
  client(): SlackClient {
    return {
      postMessage: async (channel: string, text: string, opts: { username?: string } = {}) => {
        const code = this.failPost.shift();
        if (code) throw new SlackApiError("chat.postMessage", code);
        this.posts.push({ channel, text, ...(opts.username ? { username: opts.username } : {}) });
        return { ts: `17000.${this.posts.length}` };
      },
      joinChannel: async (id: string) => {
        this.joins.push(id);
      },
      listChannels: async () => [
        { id: "C0RND", name: "random", is_member: false },
        { id: "C0ANN", name: "announce", is_member: true },
        { id: "G0SEC", name: "secret", is_private: true, is_member: true },
        { id: "C0OLD", name: "old", is_archived: true },
      ],
    } as unknown as SlackClient;
  }
}

let slack: FakeSlack;
let bots: SlackBots;
let seq = 0;

function build(overrides: Partial<SlackBotsDeps> = {}): SlackBots {
  return new SlackBots({
    db: makeImportD1().d1,
    slack: slack.client(),
    orgId: "org_devhub",
    now: () => "2026-12-02T00:00:00.000Z",
    newId: () => `sbot_${++seq}`,
    eventTitle: async (id) => (id === "event_1" ? "新入生勧誘イベント" : null),
    ...overrides,
  });
}

const input = { name: "告知ボット", channelId: "C0ANN", channelName: "#announce", message: "{イベント名} の参加者募集中です" };

beforeEach(() => {
  slack = new FakeSlack();
  bots = build();
});

describe("SlackBots", () => {
  it("creates, lists, edits with an optimistic lock, and deletes", async () => {
    const created = await bots.create(EV, input, ADMIN);
    expect(created).toMatchObject({ name: "告知ボット", channelName: "announce", eventId: EV, version: 1, lastSentAt: null });
    // 別のイベントからは見えないし、触れない。
    expect((await bots.list("event_2")).items).toEqual([]);
    await expect(bots.update("event_2", created.id, { ...input, expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(bots.send("event_2", created.id, "req", ADMIN)).rejects.toMatchObject({ status: 404 });
    expect((await bots.list(EV)).items.map((b) => b.id)).toEqual([created.id]);

    const updated = await bots.update(EV, created.id, { ...input, message: "更新", expectedVersion: 1 });
    expect(updated).toMatchObject({ message: "更新", version: 2 });
    await expect(bots.update(EV, created.id, { ...input, expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });

    await bots.remove(EV, created.id);
    expect((await bots.list(EV)).items).toEqual([]);
    await expect(bots.remove(EV, created.id)).rejects.toMatchObject({ status: 404 });
  });

  it("rejects invalid input with field errors", async () => {
    await expect(bots.create(EV, { name: "", channelId: "general", message: "" }, ADMIN)).rejects.toMatchObject({ status: 400 });
  });

  it("sends with the event title substituted and the bot name as username", async () => {
    const b = await bots.create(EV, input, ADMIN);
    const res = await bots.send(EV, b.id, "req", ADMIN);
    expect(res.ok).toBe(true);
    expect(slack.posts).toEqual([{ channel: "C0ANN", text: "新入生勧誘イベント の参加者募集中です", username: "告知ボット" }]);
    expect(res.bot.lastSentAt).toBe("2026-12-02T00:00:00.000Z");
  });

  it("joins a public channel once on not_in_channel and retries", async () => {
    const b = await bots.create(EV, input, ADMIN);
    slack.failPost.push("not_in_channel");
    const res = await bots.send(EV, b.id, "req", ADMIN);
    expect(res.ok).toBe(true);
    expect(slack.joins).toEqual(["C0ANN"]);
  });

  it("records a Slack failure on the bot and clears it after a success", async () => {
    const b = await bots.create(EV, { ...input, channelId: "G0SEC" }, ADMIN);
    slack.failPost.push("not_in_channel");
    const failed = await bots.send(EV, b.id, "req", ADMIN);
    expect(failed.ok).toBe(false);
    expect(slack.joins).toEqual([]); // private: needs an invite, never auto-join
    expect((await bots.list(EV)).items[0]!.lastSendError?.code).toBe("not_in_channel");
    const ok = await bots.send(EV, b.id, "req", ADMIN);
    expect(ok.ok).toBe(true);
    expect((await bots.list(EV)).items[0]!.lastSendError).toBeNull();
  });

  it("lists non-archived channels sorted by name", async () => {
    expect((await bots.channels()).items.map((c) => c.name)).toEqual(["announce", "random", "secret"]);
  });

  it("answers 412 for send/channels when SLACK_BOT_TOKEN is not set, and list says configured=false", async () => {
    const off = build({ slack: null });
    const b = await off.create(EV, input, ADMIN);
    await expect(off.send(EV, b.id, "req", ADMIN)).rejects.toMatchObject({ status: 412 });
    await expect(off.channels()).rejects.toMatchObject({ status: 412 });
    expect((await off.list(EV)).configured).toBe(false);
  });
});

describe("Slack bot routes", () => {
  const app = (keys: identity.PermissionKey[], eventExists = true) =>
    createApp(makeDeps({ slackBots: bots, authz: fakeAuthz(new Set(keys)), eventClient: new FakeEventClient(eventExists) }));

  it("serves CRUD + send over HTTP for the editor", async () => {
    const a = app(BOT_KEYS);
    const created = await call(a, "POST", "/chat/events/event_1/slack-bots", { userId: ADMIN, body: input });
    expect(created.status).toBe(201);
    const id = (created.json as slackBot.SlackBot).id;
    expect((await call(a, "GET", "/chat/events/event_1/slack-bots", { userId: ADMIN })).json.items).toHaveLength(1);
    expect((await call(a, "PUT", `/chat/events/event_1/slack-bots/${id}`, { userId: ADMIN, body: { ...input, expectedVersion: 1 } })).status).toBe(200);
    const sent = await call(a, "POST", `/chat/events/event_1/slack-bots/${id}/send`, { userId: ADMIN });
    expect(sent.status).toBe(200);
    expect((sent.json as slackBot.SendSlackBotResponse).ok).toBe(true);
    expect((await call(a, "DELETE", `/chat/events/event_1/slack-bots/${id}`, { userId: ADMIN })).status).toBe(204);
  });

  it("lets a viewer list but not write or send; chat keys alone grant nothing", async () => {
    const viewer = app(["app:slackbot:view", "event:read"]);
    expect((await call(viewer, "GET", "/chat/events/event_1/slack-bots", { userId: ADMIN })).status).toBe(200);
    expect((await call(viewer, "POST", "/chat/events/event_1/slack-bots", { userId: ADMIN, body: input })).status).toBe(403);
    expect((await call(viewer, "POST", "/chat/events/event_1/slack-bots/x/send", { userId: ADMIN })).status).toBe(403);
    const chatOnly = app(["app:chat:view", "app:chat:edit"]);
    expect((await call(chatOnly, "GET", "/chat/events/event_1/slack-bots", { userId: ADMIN })).status).toBe(403);
    // ガントと同じく event:read も要る。
    expect((await call(app(["app:slackbot:view", "app:slackbot:edit"]), "GET", "/chat/events/event_1/slack-bots", { userId: ADMIN })).status).toBe(403);
  });

  it("404s an event the caller cannot read (or that does not exist)", async () => {
    const a = app(BOT_KEYS, false);
    expect((await call(a, "GET", "/chat/events/event_x/slack-bots", { userId: ADMIN })).status).toBe(404);
    expect((await call(a, "POST", "/chat/events/event_x/slack-bots", { userId: ADMIN, body: input })).status).toBe(404);
  });
});

describe("POST /internal/slack-post (定例リマインドなど、ほかのサービスからの 1 件投稿)", () => {
  const app = () => createApp(makeDeps({ slackBots: bots, authz: fakeAuthz(new Set()) }));
  const body = { channelId: "C0ANNOUNCE1", text: "<!channel>\n本日の定例です", username: "定例リマインド" };

  it("posts the fixed text for an internal caller and answers the Slack ts", async () => {
    const res = await call(app(), "POST", "/internal/slack-post", { internal: true, body });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, ts: "17000.1" });
    expect(slack.posts).toEqual([{ channel: "C0ANNOUNCE1", text: "<!channel>\n本日の定例です", username: "定例リマインド" }]);
  });

  it("refuses a caller without x-dub-internal and never posts", async () => {
    const res = await call(app(), "POST", "/internal/slack-post", { userId: ADMIN, body });
    expect(res.status).toBe(403);
    expect(slack.posts).toEqual([]);
  });

  it("joins a public channel once on not_in_channel; a Slack failure is 200 + ok:false", async () => {
    slack.failPost.push("not_in_channel");
    expect((await call(app(), "POST", "/internal/slack-post", { internal: true, body })).json.ok).toBe(true);
    expect(slack.joins).toEqual(["C0ANNOUNCE1"]);
    slack.failPost.push("channel_not_found");
    const failed = await call(app(), "POST", "/internal/slack-post", { internal: true, body });
    expect(failed.status).toBe(200);
    expect(failed.json).toMatchObject({ ok: false, error: { code: "channel_not_found" } });
  });

  it("rejects a bad channel id or an empty text; 412 when no Slack token", async () => {
    expect((await call(app(), "POST", "/internal/slack-post", { internal: true, body: { ...body, channelId: "general" } })).status).toBe(400);
    expect((await call(app(), "POST", "/internal/slack-post", { internal: true, body: { ...body, text: "  " } })).status).toBe(400);
    const off = createApp(makeDeps({ slackBots: build({ slack: null }), authz: fakeAuthz(new Set()) }));
    expect((await call(off, "POST", "/internal/slack-post", { internal: true, body })).status).toBe(412);
  });
});
