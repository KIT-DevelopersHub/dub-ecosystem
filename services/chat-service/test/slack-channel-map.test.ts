// T-1167 段階A: 対応表・ロール結び (src/slack-channel-map.ts)。本物の migration を流した in-memory SQLite で、
// ドメインと HTTP ルート (chat:slack_import のゲート) を確かめる。Slack には触れない部品なので Slack の偽物は無い。
import { beforeEach, describe, expect, it } from "vitest";
import { SlackChannelMap } from "../src/slack-channel-map";
import { count, makeImportD1, type RawDb } from "./import-d1";
import { ALL_CHAT_KEYS, call, createApp, fakeAuthz, makeDeps } from "./harness";

const ORG = "org_devhub";
const ADMIN = "usr_admin";
const NOW = "2026-12-28T00:00:00.000Z";

let raw: RawDb;
let map: SlackChannelMap;
let seq: number;

function seedChannel(id: string): void {
  raw
    .prepare("INSERT INTO chat_channels (id, type, visibility, name, created_by, version, created_at, updated_at) VALUES (?, 'topic', 'public', ?, ?, 1, ?, ?)")
    .run(id, id, ADMIN, NOW, NOW);
}

beforeEach(() => {
  const d = makeImportD1();
  raw = d.raw;
  seq = 0;
  map = new SlackChannelMap({ db: d.d1, orgId: ORG, now: () => NOW, newId: () => `csmap_${++seq}` });
  seedChannel("chan_a");
  seedChannel("chan_b");
});

const input = { dubChannelId: "chan_a", slackChannelId: "C0DUBA", slackChannelName: "dub-a" };

describe("SlackChannelMap", () => {
  it("creates, lists and strips a leading #", async () => {
    const e = await map.create({ ...input, slackChannelName: "#dub-a" }, ADMIN);
    expect(e).toMatchObject({ id: "csmap_1", dubChannelId: "chan_a", slackChannelId: "C0DUBA", slackChannelName: "dub-a", version: 1, createdBy: ADMIN });
    expect((await map.list()).items).toEqual([e]);
  });

  it("only accepts dub- channels, real Slack ids and existing Dub channels", async () => {
    await expect(map.create({ ...input, slackChannelName: "general" }, ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(map.create({ ...input, slackChannelName: "dub-" }, ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(map.create({ ...input, slackChannelId: "x" }, ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(map.create({ ...input, dubChannelId: "nope" }, ADMIN)).rejects.toMatchObject({ status: 404 });
    expect(count(raw, "chat_slack_channel_map")).toBe(0);
  });

  it("keeps the mapping one-to-one (409 on a repeat of either side)", async () => {
    await map.create(input, ADMIN);
    await expect(map.create(input, ADMIN)).rejects.toMatchObject({ status: 409 });
    await expect(map.create({ ...input, dubChannelId: "chan_b" }, ADMIN)).rejects.toMatchObject({ status: 409 });
    await expect(map.create({ ...input, slackChannelId: "C0DUBB", slackChannelName: "dub-b" }, ADMIN)).rejects.toMatchObject({ status: 409 });
  });

  it("updates with optimistic version, 409 on a stale one, 404 when gone", async () => {
    const e = await map.create(input, ADMIN);
    const u = await map.update(e.id, { ...input, slackChannelName: "dub-a2", expectedVersion: 1 });
    expect(u).toMatchObject({ slackChannelName: "dub-a2", version: 2 });
    await expect(map.update(e.id, { ...input, expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });
    await expect(map.update(e.id, { ...input })).rejects.toMatchObject({ status: 400 });
    await expect(map.update("nope", { ...input, expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
  });

  it("removes a row (404 the second time)", async () => {
    const e = await map.create(input, ADMIN);
    await map.remove(e.id);
    await expect(map.remove(e.id)).rejects.toMatchObject({ status: 404 });
  });

  it("replaces a channel's roles as a whole, de-duplicated and sorted", async () => {
    expect(await map.listRoles("chan_a")).toEqual({ channelId: "chan_a", roleIds: [] });
    expect(await map.setRoles("chan_a", { roleIds: ["role_b", "role_a", "role_b"] }, ADMIN)).toEqual({ channelId: "chan_a", roleIds: ["role_a", "role_b"] });
    await map.setRoles("chan_a", { roleIds: ["role_c"] }, ADMIN);
    expect((await map.listRoles("chan_a")).roleIds).toEqual(["role_c"]);
    await map.setRoles("chan_a", { roleIds: [] }, ADMIN);
    expect((await map.listRoles("chan_a")).roleIds).toEqual([]);
  });

  it("rejects bad role lists and unknown channels", async () => {
    await expect(map.setRoles("chan_a", { roleIds: "x" }, ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(map.setRoles("chan_a", { roleIds: [""] }, ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(map.setRoles("chan_a", { roleIds: Array.from({ length: 21 }, (_, i) => `r${i}`) }, ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(map.setRoles("nope", { roleIds: ["r"] }, ADMIN)).rejects.toMatchObject({ status: 404 });
  });
});

describe("slack-sync routes", () => {
  const KEYS: typeof ALL_CHAT_KEYS = [...ALL_CHAT_KEYS, "chat:slack_import"];
  const app = (keys = KEYS) => createApp(makeDeps({ slackChannelMap: map, authz: fakeAuthz(new Set(keys)) }));

  it("works end to end for an admin", async () => {
    const a = app();
    const created = await call(a, "POST", "/chat/slack-sync/map", { userId: ADMIN, body: input });
    expect(created.status).toBe(201);
    expect((await call(a, "GET", "/chat/slack-sync/map", { userId: ADMIN })).json.items).toHaveLength(1);
    const put = await call(a, "PUT", `/chat/slack-sync/map/${created.json.id}`, { userId: ADMIN, body: { ...input, expectedVersion: 1 } });
    expect(put.json.version).toBe(2);
    const roles = await call(a, "PUT", "/chat/slack-sync/channel-roles/chan_a", { userId: ADMIN, body: { roleIds: ["role_a"] } });
    expect(roles.json).toEqual({ channelId: "chan_a", roleIds: ["role_a"] });
    expect((await call(a, "GET", "/chat/slack-sync/channel-roles/chan_a", { userId: ADMIN })).json.roleIds).toEqual(["role_a"]);
    expect((await call(a, "DELETE", `/chat/slack-sync/map/${created.json.id}`, { userId: ADMIN })).status).toBe(204);
  });

  it("needs chat:slack_import: every other chat key still gets 403; 412 when not wired", async () => {
    const a = app(ALL_CHAT_KEYS);
    expect((await call(a, "GET", "/chat/slack-sync/map", { userId: ADMIN })).status).toBe(403);
    expect((await call(a, "POST", "/chat/slack-sync/map", { userId: ADMIN, body: input })).status).toBe(403);
    expect((await call(a, "PUT", "/chat/slack-sync/channel-roles/chan_a", { userId: ADMIN, body: { roleIds: [] } })).status).toBe(403);
    const unwired = createApp(makeDeps({ authz: fakeAuthz(new Set(KEYS)) }));
    expect((await call(unwired, "GET", "/chat/slack-sync/map", { userId: ADMIN })).status).toBe(412);
  });
});
