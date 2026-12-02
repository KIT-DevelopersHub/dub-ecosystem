// 定例 Meeting アプリ (src/teirei.ts): 定例と回の CRUD・前の回のコピー・楽観ロックを、本物の migration で作った
// in-memory SQLite で確かめる。HTTP ルートは app:teirei:* の門と、無いイベントの 404 まで。
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { identity, teirei as T } from "@dub/types";
import { Teirei } from "../src/teirei";
import { makeD1 } from "./d1";
import { call, createApp, fakeAuthz, makeDeps } from "./harness";
import type { EventRow } from "../src/types";

const EV = "event_1";
const KEYS: identity.PermissionKey[] = ["app:teirei:view", "app:teirei:edit", "event:read"];
const MIGRATIONS = ["0001_init.sql", "0008_event_teirei.sql"].map((f) => new URL(`../../../infra/d1/migrations/event/${f}`, import.meta.url));

let seq = 0;
function build(): Teirei {
  const { d1, raw } = makeD1();
  for (const m of MIGRATIONS) raw.exec(readFileSync(m, "utf8"));
  // event_id は event_events を参照する (D1 も外部キーを守る)。
  raw.exec("INSERT INTO event_events (id, org_id, title, phase, version, created_by, created_at, updated_at) VALUES ('event_1', 'org_devhub', '北陸ITカンファレンス', 'planning', 1, 'u', '2026-08-01', '2026-08-01')");
  return new Teirei({ db: d1, orgId: "org_devhub", now: () => "2026-12-02T00:00:00.000Z", newId: (p) => `${p}_${++seq}` });
}

const settings = { title: "全体定例", weekday: 1, startTime: "20:00", location: "Lab2 206", url: "" };

let store: Teirei;
beforeEach(() => {
  store = build();
});

describe("Teirei store", () => {
  it("creates a meeting with its first session (default agenda) scoped to the event", async () => {
    const { meeting, session } = await store.create(EV, { ...settings, firstNumber: 16, firstDate: "2026-11-30" }, "usr_1");
    expect(meeting).toMatchObject({ title: "全体定例", eventId: EV, version: 1, sessionCount: 1, latestSession: { number: 16, date: "2026-11-30" } });
    expect(session.content.sections[0]!.title).toBe("新メンバー紹介");
    expect((await store.list(EV)).items).toHaveLength(1);
    expect((await store.list("event_other")).items).toHaveLength(0);
    await expect(store.listSessions("event_other", meeting.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("creates the next session by copying the latest one (number +1, next weekday, carried homework)", async () => {
    const { meeting, session } = await store.create(EV, { ...settings, firstNumber: 16, firstDate: "2026-11-30" }, "usr_1");
    const content: T.SessionContent = {
      ...session.content,
      homework: [{ id: "h1", text: "見積もり", assignee: "当日運営", due: null, done: false, fromNumber: null }],
      decisions: [{ id: "d1", text: "前夜祭あり" }],
    };
    const saved = await store.updateSession(EV, meeting.id, session.id, { date: session.date, content, expectedVersion: 1 });
    expect(saved.version).toBe(2);
    const next = await store.createNext(EV, meeting.id, {}, "usr_1");
    expect(next).toMatchObject({ number: 17, date: "2026-12-07" });
    expect(next.content.decisions).toEqual([]);
    expect(next.content.carriedHomework).toEqual([{ ...content.homework[0], fromNumber: 16 }]);
    const sessions = await store.listSessions(EV, meeting.id);
    expect(sessions.items.map((s) => s.number)).toEqual([17, 16]);
    const custom = await store.createNext(EV, meeting.id, { date: "2026-12-15" }, "usr_1");
    expect(custom).toMatchObject({ number: 18, date: "2026-12-15" });
  });

  it("rejects stale versions and invalid content", async () => {
    const { meeting, session } = await store.create(EV, { ...settings, firstNumber: 1, firstDate: "2026-11-30" }, "usr_1");
    await expect(store.updateSession(EV, meeting.id, session.id, { date: "2026-11-30", content: session.content, expectedVersion: 5 })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(store.updateSession(EV, meeting.id, session.id, { date: "bad", content: session.content, expectedVersion: 1 })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    const renamed = await store.update(EV, meeting.id, { ...settings, title: "運営定例", expectedVersion: 1 });
    expect(renamed).toMatchObject({ title: "運営定例", version: 2 });
    await expect(store.update(EV, meeting.id, { ...settings, expectedVersion: 1 })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("deletes a session and a whole meeting (with its sessions)", async () => {
    const { meeting, session } = await store.create(EV, { ...settings, firstNumber: 1, firstDate: "2026-11-30" }, "usr_1");
    const next = await store.createNext(EV, meeting.id, {}, "usr_1");
    await store.removeSession(EV, meeting.id, next.id);
    expect((await store.listSessions(EV, meeting.id)).items.map((s) => s.id)).toEqual([session.id]);
    await store.remove(EV, meeting.id);
    expect((await store.list(EV)).items).toEqual([]);
  });
});

describe("HTTP /events/:id/teirei", () => {
  function seedEvent(deps: ReturnType<typeof makeDeps>): void {
    const row: EventRow = {
      id: EV, orgId: "org_devhub", title: "北陸ITカンファレンス", description: null, phase: "planning", startsAt: null, endsAt: null,
      archivedAt: null, version: 1, createdBy: "u", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
    };
    deps.repo.seedEvent(row);
  }

  it("serves the app behind app:teirei:* and 404s an unknown event", async () => {
    const deps = makeDeps({ ...fakeAuthz(KEYS), teirei: build() });
    seedEvent(deps);
    const app = createApp(deps);
    const created = await call(app, "POST", `/events/${EV}/teirei`, { body: { ...settings, firstNumber: 1, firstDate: "2026-11-30" } });
    expect(created.status).toBe(201);
    const next = await call(app, "POST", `/events/${EV}/teirei/${created.json.meeting.id}/sessions`);
    expect(next.status).toBe(201);
    expect(next.json.number).toBe(2);
    expect((await call(app, "GET", `/events/${EV}/teirei`)).json.items[0].sessionCount).toBe(2);
    expect((await call(app, "GET", "/events/event_missing/teirei")).status).toBe(404);
  });

  it("is closed to a role without the app (403) and read-only at 閲覧", async () => {
    const none = createApp(makeDeps({ ...fakeAuthz(["app:events:view", "event:read"]), teirei: build() }));
    expect((await call(none, "GET", `/events/${EV}/teirei`)).status).toBe(403);
    const viewerDeps = makeDeps({ ...fakeAuthz(["app:teirei:view", "event:read"]), teirei: build() });
    seedEvent(viewerDeps);
    const viewer = createApp(viewerDeps);
    expect((await call(viewer, "GET", `/events/${EV}/teirei`)).status).toBe(200);
    expect((await call(viewer, "POST", `/events/${EV}/teirei`, { body: { ...settings, firstNumber: 1, firstDate: "2026-11-30" } })).status).toBe(403);
  });
});
