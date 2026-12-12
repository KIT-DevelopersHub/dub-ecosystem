// Inviting a few at a time (INVITE_BATCH per write, INVITE_DAILY_MAX new people a day for the whole
// account), who Google mails (sendUpdates), and that a write that changes attendees is tried once.
import { describe, it, expect, vi, afterEach } from "vitest";
import { createMockCalendarClient } from "../src/calendar-mock-client";
import { createGoogleCalendarClient } from "../src/google/calendar-client";
import { createInMemorySyncState } from "../src/meeting-sync-state";
import { INVITE_BATCH, INVITE_DAILY_MAX } from "../src/meetings-service";
import type { ActiveUser } from "../src/role-membership";
import { buildMeetings, fakeRoster } from "./helpers";

const members = (n: number, prefix = "m"): ActiveUser[] =>
  Array.from({ length: n }, (_, i) => ({ id: `usr_${prefix}${String(i).padStart(2, "0")}`, email: `${prefix}${String(i).padStart(2, "0")}@dub.example`, name: `${prefix}${i}`, roleIds: ["role_dev"] }));
const BASE = { title: "全体定例", targetId: "role_dev", startsAt: "2026-10-20T10:00:00.000Z", durationMinutes: 60, recurrence: "weekly" };

function setup(users: ActiveUser[]) {
  const calendar = createMockCalendarClient();
  const syncState = createInMemorySyncState();
  const now = { iso: "2026-10-14T00:00:00.000Z" };
  const built = buildMeetings({ roster: fakeRoster({}, { role_dev: "開発" }, users), calendar, syncState, now: () => now.iso, googleBudget: 100 });
  return { ...built, calendar, syncState, now };
}

afterEach(() => vi.restoreAllMocks());

describe("create invites the first INVITE_BATCH people only", () => {
  it("inserts 10 of 25, records 10 on the ledger and in the day's count", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service, store, calendar, syncState } = setup(members(25));
    const m = await service.create("usr_admin", BASE);

    expect(calendar.state.writes).toEqual([{ op: "insert", sendUpdates: "all", attendees: INVITE_BATCH }]);
    expect(await store.listInvites(m.id)).toHaveLength(INVITE_BATCH);
    expect(m.attendeeCount).toBe(INVITE_BATCH);
    expect((await syncState.load()).inviteDays).toEqual({ "2026-10-14": INVITE_BATCH });
  });

  it("a small meeting is invited whole, as before", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service, store, calendar } = setup(members(4));
    const m = await service.create("usr_admin", BASE);
    expect(calendar.state.writes[0]!.attendees).toBe(4);
    expect(await store.listInvites(m.id)).toHaveLength(4);
  });

  it("people are invited in the order the targets were listed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const users = [...members(25), { id: "usr_zed", email: "zed@dub.example", name: "zed", roleIds: [] }];
    const { service, store } = setup(users);
    const m = await service.create("usr_admin", { ...BASE, targetId: undefined, targets: [{ kind: "person", id: "usr_zed" }, { kind: "role", id: "role_dev" }] });
    const invited = (await store.listInvites(m.id)).map((i) => i.email);
    expect(invited).toHaveLength(INVITE_BATCH);
    expect(invited).toContain("zed@dub.example");
  });

  it("a refused insert gives the day's count back", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service, calendar, syncState } = setup(members(25));
    calendar.insertEvent = async () => {
      throw new Error("boom");
    };
    await expect(service.create("usr_admin", BASE)).rejects.toThrow("boom");
    expect((await syncState.load()).inviteDays["2026-10-14"] ?? 0).toBe(0);
  });
});

describe("the sync adds the rest a few a day", () => {
  it("at most INVITE_BATCH per write and INVITE_DAILY_MAX a day for the account, then the next day", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service, store, calendar, now } = setup(members(36));
    const m = await service.create("usr_admin", BASE); // 10 today
    const count = async () => (await store.listInvites(m.id)).length;
    expect(await count()).toBe(10);

    await service.sync({ system: true }); // 5 more fit in today's 15
    expect(await count()).toBe(INVITE_DAILY_MAX);
    const writes = calendar.state.writes.length;
    await service.sync({ system: true });
    expect(await count()).toBe(INVITE_DAILY_MAX);
    expect(calendar.state.writes.length).toBe(writes); // nothing more today, and no empty patch

    now.iso = "2026-10-15T00:00:00.000Z"; // the next JST day
    await service.sync({ system: true });
    expect(await count()).toBe(INVITE_DAILY_MAX + INVITE_BATCH);
    now.iso = "2026-10-15T03:00:00.000Z";
    await service.sync({ system: true });
    expect(await count()).toBe(INVITE_DAILY_MAX + INVITE_BATCH + 5);
    now.iso = "2026-10-16T00:00:00.000Z";
    await service.sync({ system: true });
    expect(await count()).toBe(36);
    // The event itself holds the same 36.
    const ev = await calendar.getEvent(store.meetings.get(m.id)!.calendarId, store.meetings.get(m.id)!.googleEventId);
    expect(ev!.attendees).toHaveLength(36);
  });

  it("the day's room is shared by every meeting of the account", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service, store, now } = setup(members(30));
    const a = await service.create("usr_admin", BASE);
    const b = await service.create("usr_admin", { ...BASE, title: "別の定例" });
    expect(now.iso).toBe("2026-10-14T00:00:00.000Z");
    await service.sync({ system: true }); // 20 sent by the creates; the day's 15 are already spent
    expect((await store.listInvites(a.id)).length + (await store.listInvites(b.id)).length).toBe(20);
  });

  it("a failed patch gives the room back", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service, calendar, syncState, now } = setup(members(25));
    await service.create("usr_admin", BASE);
    now.iso = "2026-10-15T00:00:00.000Z";
    const real = calendar.patchEvent;
    calendar.patchEvent = async () => {
      throw new Error("boom");
    };
    await service.sync({ system: true });
    expect((await syncState.load()).inviteDays["2026-10-15"] ?? 0).toBe(0);
    calendar.patchEvent = real;
  });
});

describe("sendUpdates", () => {
  it("taking people off only mails nobody; adding people mails (all)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const users = members(4);
    const { service, calendar, now } = setup(users);
    await service.create("usr_admin", BASE);

    users[3]!.roleIds = []; // leaves the role
    now.iso = "2026-10-14T01:00:00.000Z";
    await service.sync({ system: true });
    expect(calendar.state.writes.at(-1)).toEqual({ op: "patch", sendUpdates: "none", attendees: 3 });

    users.push({ id: "usr_new", email: "new@dub.example", name: "new", roleIds: ["role_dev"] });
    now.iso = "2026-10-14T02:00:00.000Z";
    await service.sync({ system: true });
    expect(calendar.state.writes.at(-1)).toEqual({ op: "patch", sendUpdates: "all", attendees: 4 });
  });
});

describe("real Calendar client", () => {
  const token = { getAccessToken: async () => "t", grantedScopes: async () => null };
  const ok = () => new Response(JSON.stringify({ id: "e" }), { status: 200 });

  it("sendUpdates defaults to all and the caller can choose", async () => {
    const urls: URL[] = [];
    const fetchImpl = (async (input: string) => (urls.push(new URL(String(input))), ok())) as unknown as typeof fetch;
    const c = createGoogleCalendarClient({ token, fetchImpl });
    const input = { summary: "x", description: null, start: "2026-10-20T10:00:00.000Z", end: "2026-10-20T11:00:00.000Z", timeZone: "Asia/Tokyo", recurrence: [], attendees: [] };
    await c.insertEvent("cal", input);
    await c.insertEvent("cal", input, { sendUpdates: "none" });
    await c.patchEvent("cal", "e", { attendees: [] });
    await c.patchEvent("cal", "e", { attendees: [] }, { sendUpdates: "none" });
    await c.deleteEvent("cal", "e");
    await c.deleteEvent("cal", "e", { sendUpdates: "none" });
    expect(urls.map((u) => u.searchParams.get("sendUpdates"))).toEqual(["all", "none", "all", "none", "all", "none"]);
  });

  it("a patch that changes attendees is not retried on a 5xx", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const c = createGoogleCalendarClient({ token });
      await expect(c.patchEvent("cal", "e", { attendees: [{ email: "a@b.c" }] })).rejects.toBeDefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
