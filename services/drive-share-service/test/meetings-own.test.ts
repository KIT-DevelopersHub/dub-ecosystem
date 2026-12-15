// 自分のミーティング (calendar:meetings_own, T-411 PR-1): a member (カレンダー 閲覧 + meetings_view + meetings_own, NOT カレンダー
// 編集, NOT meetings_edit) creates a meeting of their own over the real app: individual members only, at most
// OWN_MAX_PEOPLE, the author always in, no 出席 tracking, OWN_DAILY_MAX a day; changes / deletes / re-syncs only what
// they made; another member's meeting and the 全体定例 are untouched; and sees only meetings they made or are in.
import { describe, it, expect } from "vitest";
import { createApp } from "../src/app";
import { createDriveShareService } from "../src/service";
import { createMockDriveShareClient } from "../src/mock-client";
import { staticMemberDirectory } from "../src/member-directory";
import { createInMemoryAttendanceStore } from "../src/attendance-store";
import { OWN_DAILY_MAX, OWN_MAX_PEOPLE } from "../src/meeting-rules";
import type { ActiveUser } from "../src/role-membership";
import { AUTHED, buildAttendance, buildGoogleLink, buildMeetings, buildRoleGrants, fakeRoster, memAuthz, stubGoogleAccount } from "./helpers";

const USERS: ActiveUser[] = [
  { id: "usr_m1", email: "m1@dub.example", name: "メンバー1", roleIds: ["role_dev"] },
  { id: "usr_m2", email: "m2@dub.example", name: "メンバー2", roleIds: ["role_dev"] },
  { id: "usr_m3", email: "m3@dub.example", name: "メンバー3", roleIds: ["role_pr"] },
  { id: "usr_bot", email: "bot@developershub.jp", name: "bot", roleIds: ["role_pr"] },
  ...Array.from({ length: 12 }, (_, i) => ({ id: `usr_x${i}`, email: `x${i}@dub.example`, name: `X${i}`, roleIds: ["role_pr"] })),
];
const MEMBER_KEYS = new Set(["app:calendar:view", "calendar:meetings_view", "calendar:meetings_own"]);
const ADMIN_KEYS = new Set(["app:calendar:view", "app:calendar:edit", "calendar:meetings_view", "calendar:meetings_own", "calendar:meetings_edit"]);
const JSON_HDR = { "content-type": "application/json" };
const as = (userId: string) => ({ "x-dub-user-id": userId, ...JSON_HDR });

const BASE = { title: "ひとりMTG", startsAt: "2026-10-20T10:00:00.000Z", durationMinutes: 30, recurrence: "none" };
const person = (id: string) => ({ kind: "person", id });

function setup(opts: { now?: () => string } = {}) {
  const client = createMockDriveShareClient();
  const { service: roleGrants } = buildRoleGrants({ drive: client, roster: fakeRoster({}) });
  // One attendance store for both: a 定例 flagged through the attendance side is what the meetings service must see.
  const attendanceStore = createInMemoryAttendanceStore();
  const attendance = buildAttendance({ store: attendanceStore });
  const meetings = buildMeetings({
    attendance: attendanceStore,
    roster: fakeRoster({}, { role_dev: "開発", role_pr: "広報" }, USERS),
    directory: staticMemberDirectory(Object.fromEntries(USERS.map((u) => [u.id, { gmail: `${u.id}@gmail.com`, name: u.name }]))),
    ...(opts.now ? { now: opts.now } : {}),
  });
  const app = createApp({
    service: createDriveShareService({ client, config: { listPageSize: 50 } }),
    roleGrants,
    // admin = usr_admin; everyone else is a member.
    authz: memAuthz((u, k) => (u === "usr_admin" ? ADMIN_KEYS : MEMBER_KEYS).has(k)),
    googleAccount: stubGoogleAccount(),
    meetings: async () => meetings.service,
    attendance: () => attendance.service,
    googleLink: () => buildGoogleLink().service,
  });
  const post = (user: string, body: unknown) => app.request("/meetings", { method: "POST", headers: as(user), body: JSON.stringify(body) });
  return { app, meetings, attendance, attendanceStore, post };
}

describe("member creates a meeting of their own", () => {
  it("201 with the author invited even when left out of targets", async () => {
    const { post, app } = setup();
    const res = await post("usr_m1", { ...BASE, targets: [person("usr_m2")] });
    expect(res.status).toBe(201);
    const m = (await res.json()) as any;
    expect(m).toMatchObject({ title: "ひとりMTG", createdBy: "usr_m1", attendeeCount: 2, trackAttendance: false });
    expect(m.targets.map((t: any) => t.id).sort()).toEqual(["usr_m1", "usr_m2"]);
    expect(m.targetId).toBe("people");
    const list = (await (await app.request("/meetings", { headers: as("usr_m1") })).json()) as any;
    expect(list.items).toHaveLength(1);
  });

  it("refuses 全体 and roles (403 own_people_only), also through the legacy targetId", async () => {
    const { post, meetings } = setup();
    for (const body of [
      { ...BASE, targets: [{ kind: "all", id: "all" }] },
      { ...BASE, targets: [{ kind: "role", id: "role_dev" }] },
      { ...BASE, targets: [person("usr_m2"), { kind: "role", id: "role_dev" }] },
      { ...BASE, targetId: "role_dev" },
      { ...BASE, targetId: "all" },
    ]) {
      const res = await post("usr_m1", body);
      expect(res.status).toBe(403);
      expect(((await res.json()) as any).error.details.reason).toBe("own_people_only");
    }
    expect(await meetings.store.listMeetings("org_devhub")).toEqual([]);
  });

  it(`at most ${OWN_MAX_PEOPLE} people including the author`, async () => {
    const { post } = setup();
    const ids = Array.from({ length: OWN_MAX_PEOPLE - 1 }, (_, i) => person(`usr_x${i}`));
    expect((await post("usr_m1", { ...BASE, targets: ids })).status).toBe(201); // + author = 10
    const res = await post("usr_m1", { ...BASE, targets: [...ids, person("usr_x11")] }); // + author = 11
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.details.reason).toBe("own_too_many_people");
  });

  it("no 出席 tracking (that is a 定例)", async () => {
    const { post } = setup();
    const res = await post("usr_m1", { ...BASE, targets: [person("usr_m2")], trackAttendance: true });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.details.reason).toBe("own_no_attendance");
  });

  it(`at most ${OWN_DAILY_MAX} a day per person, and the limit is per person`, async () => {
    const { post } = setup({ now: () => "2026-10-14T03:00:00.000Z" });
    for (let i = 0; i < OWN_DAILY_MAX; i++) expect((await post("usr_m1", { ...BASE, targets: [person("usr_m2")] })).status).toBe(201);
    const over = await post("usr_m1", { ...BASE, targets: [person("usr_m2")] });
    expect(over.status).toBe(403);
    expect(((await over.json()) as any).error.details.reason).toBe("own_daily_limit");
    expect((await post("usr_m2", { ...BASE, targets: [person("usr_m1")] })).status).toBe(201);
  });

  it("an admin (meetings_edit + カレンダー 編集) is not restricted: roles, 全体, 出席", async () => {
    const { post } = setup();
    const res = await post("usr_admin", { ...BASE, targets: [{ kind: "all", id: "all" }], trackAttendance: true });
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).trackAttendance).toBe(true);
  });
});

describe("a member changes only what they made", () => {
  it("PATCH / DELETE / sync own: ok; someone else's: 403 not_yours and nothing changes", async () => {
    const { post, app, meetings } = setup();
    const mine = (await (await post("usr_m1", { ...BASE, targets: [person("usr_m2")] })).json()) as any;
    const theirs = (await (await post("usr_m2", { ...BASE, title: "他人", targets: [person("usr_m1")] })).json()) as any;

    const patch = (id: string, body: unknown, user = "usr_m1") => app.request(`/meetings/${id}`, { method: "PATCH", headers: as(user), body: JSON.stringify(body) });
    expect((await patch(mine.id, { title: "改名" })).status).toBe(200);
    const denied = await patch(theirs.id, { title: "乗っ取り" });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as any).error.details.reason).toBe("not_yours");
    expect((await meetings.store.getMeeting("org_devhub", theirs.id))?.title).toBe("他人");

    // Widening a meeting of one's own to a role is refused too.
    const widen = await patch(mine.id, { targets: [{ kind: "role", id: "role_dev" }] });
    expect(widen.status).toBe(403);

    const sync = (id: string) => app.request(`/meetings/${id}/sync`, { method: "POST", headers: as("usr_m1") });
    expect((await sync(mine.id)).status).toBe(200);
    expect((await sync(theirs.id)).status).toBe(403);

    const del = (id: string) => app.request(`/meetings/${id}`, { method: "DELETE", headers: as("usr_m1") });
    expect((await del(theirs.id)).status).toBe(403);
    expect(await meetings.store.getMeeting("org_devhub", theirs.id)).not.toBeNull();
    expect((await del(mine.id)).status).toBe(204);
    expect(await meetings.store.getMeeting("org_devhub", mine.id)).toBeNull();
  });

  it("an update that drops the author from targets keeps the author in", async () => {
    const { post, app } = setup();
    const mine = (await (await post("usr_m1", { ...BASE, targets: [person("usr_m2")] })).json()) as any;
    const res = await app.request(`/meetings/${mine.id}`, { method: "PATCH", headers: as("usr_m1"), body: JSON.stringify({ targets: [person("usr_m3")] }) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).targets.map((t: any) => t.id).sort()).toEqual(["usr_m1", "usr_m3"]);
  });

  it("the 全体定例 an admin made cannot be changed, deleted or re-synced by a member; the admin can", async () => {
    const { post, app, attendanceStore, meetings } = setup();
    const all = (await (await post("usr_admin", { ...BASE, title: "全体定例", recurrence: "weekly", targets: [{ kind: "all", id: "all" }], trackAttendance: true })).json()) as any;
    expect(all.trackAttendance).toBe(true);
    for (const [method, path, body] of [
      ["PATCH", `/meetings/${all.id}`, { title: "x" }],
      ["DELETE", `/meetings/${all.id}`, undefined],
      ["POST", `/meetings/${all.id}/sync`, undefined],
    ] as const) {
      const res = await app.request(path, { method, headers: as("usr_m1"), ...(body ? { body: JSON.stringify(body) } : {}) });
      expect(res.status).toBe(403);
    }
    // POST /meetings/sync (everyone) is meetings_edit: the gate refuses a member outright.
    expect((await app.request("/meetings/sync", { method: "POST", headers: as("usr_m1") })).status).toBe(403);
    expect(await meetings.store.getMeeting("org_devhub", all.id)).not.toBeNull();
    expect(await attendanceStore.listRegularIds("org_devhub")).toContain(all.id);
    expect((await app.request(`/meetings/${all.id}`, { method: "DELETE", headers: as("usr_admin") })).status).toBe(204);
  });

  it("a member's own meeting that an admin later made a 定例 is no longer theirs to change", async () => {
    const { post, app, attendanceStore } = setup();
    const mine = (await (await post("usr_m1", { ...BASE, targets: [person("usr_m2")] })).json()) as any;
    await attendanceStore.setRegular("org_devhub", mine.id, true, "usr_admin", "2026-10-14T00:00:00.000Z");
    const res = await app.request(`/meetings/${mine.id}`, { method: "DELETE", headers: as("usr_m1") });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.details.reason).toBe("own_not_editable");
  });

  it("an admin changes anyone's meeting", async () => {
    const { post, app } = setup();
    const mine = (await (await post("usr_m1", { ...BASE, targets: [person("usr_m2")] })).json()) as any;
    const res = await app.request(`/meetings/${mine.id}`, { method: "PATCH", headers: as("usr_admin"), body: JSON.stringify({ title: "管理者が直す", targets: [{ kind: "role", id: "role_dev" }] }) });
    expect(res.status).toBe(200);
  });
});

describe("a member sees only meetings they made or are in", () => {
  it("list and attendees are cut to those; an admin sees all", async () => {
    const { post, app } = setup();
    const a = (await (await post("usr_m1", { ...BASE, title: "A", targets: [person("usr_m2")] })).json()) as any;
    const b = (await (await post("usr_m3", { ...BASE, title: "B", targets: [person("usr_x1")] })).json()) as any;
    const all = (await (await post("usr_admin", { ...BASE, title: "全体", targets: [{ kind: "all", id: "all" }] })).json()) as any;
    const titles = async (user: string) => ((await (await app.request("/meetings", { headers: as(user) })).json()) as any).items.map((m: any) => m.title).sort();
    expect(await titles("usr_m1")).toEqual(["A", "全体"]);
    expect(await titles("usr_m2")).toEqual(["A", "全体"]); // invited
    expect(await titles("usr_m3")).toEqual(["B", "全体"]);
    expect(await titles("usr_admin")).toEqual(["A", "B", "全体"]);
    expect((await app.request(`/meetings/${a.id}/attendees`, { headers: as("usr_m2") })).status).toBe(200);
    expect((await app.request(`/meetings/${b.id}/attendees`, { headers: as("usr_m2") })).status).toBe(404);
    expect((await app.request(`/meetings/${all.id}/attendees`, { headers: as("usr_m2") })).status).toBe(200);
    expect((await app.request(`/meetings/${b.id}/attendees`, { headers: as("usr_admin") })).status).toBe(200);
  });
});

describe("未招待 leaves out the bot accounts", () => {
  it("a bot in the 全体 target (no 名簿 Gmail) is not listed as 未招待; a person without one is", async () => {
    const users: ActiveUser[] = [
      { id: "usr_p", email: "p@dub.example", name: "人", roleIds: [] },
      { id: "usr_q", email: "q@dub.example", name: "Gmail なしの人", roleIds: [] },
      { id: "usr_b1", email: "bot@developershub.jp", name: "bot", roleIds: [] },
      { id: "usr_b2", email: "commander-bot@developershub.jp", name: "commander-bot", roleIds: [] },
      { id: "usr_b3", email: "deploy-bot@developershub.jp", name: "deploy-bot", roleIds: [] },
    ];
    const m = buildMeetings({ roster: fakeRoster({}, {}, users), directory: staticMemberDirectory({ usr_p: { gmail: "p@gmail.com", name: "人" } }) });
    const made = await m.service.create("usr_admin", { ...BASE, targets: [{ kind: "all", id: "all" }] });
    const res = await m.service.attendees(made.id);
    expect(res.notInvited.map((x) => x.userId)).toEqual(["usr_q"]);
    const sync = await m.service.syncOne(made.id);
    expect(sync.notInvited.map((x) => x.userId)).toEqual(["usr_q"]);
  });
});

void AUTHED;
