// T-388 (PR1): a meeting's 場所 goes to Google and back, and the ミーティング list says when a
// Google usage limit is holding the writes (so the screen can show it instead of a bare 409).
import { describe, it, expect, vi } from "vitest";
import { GoogleQuotaError } from "../src/drive-client";
import { createMockCalendarClient } from "../src/calendar-mock-client";
import { createInMemorySyncState } from "../src/meeting-sync-state";
import { LOCATION_MAX, validateMeeting } from "../src/meeting-rules";
import { QUOTA_PAUSE_MS } from "../src/meetings-service";
import type { ActiveUser } from "../src/role-membership";
import { buildMeetings, fakeRoster } from "./helpers";

const USERS: ActiveUser[] = ["a", "b"].map((x) => ({ id: `usr_${x}`, email: `${x}@dub.example`, name: x, roleIds: ["role_dev"] }));
const roster = () => fakeRoster({}, { role_dev: "開発" }, USERS);
const BASE = { title: "全体定例", targetId: "role_dev", startsAt: "2026-10-20T10:00:00.000Z", durationMinutes: 60, recurrence: "weekly" };
const NOW = "2026-10-14T00:00:00.000Z";

type Mock = ReturnType<typeof createMockCalendarClient>;
const eventOf = (calendar: unknown) => [...[...(calendar as Mock).state.calendars.values()][0]!.events.values()][0]!;

describe("validateMeeting: location", () => {
  it("trims it, and an empty / absent one is null", () => {
    expect(validateMeeting({ ...BASE, location: "  渋谷オフィス 3F " }).location).toBe("渋谷オフィス 3F");
    expect(validateMeeting({ ...BASE, location: "   " }).location).toBeNull();
    expect(validateMeeting(BASE).location).toBeNull();
  });
  it("rejects a non-string and an over-long one with a Japanese message", () => {
    expect(() => validateMeeting({ ...BASE, location: 5 })).toThrow("場所の形式");
    expect(() => validateMeeting({ ...BASE, location: "あ".repeat(LOCATION_MAX + 1) })).toThrow("場所は");
  });
  it("an update that omits it keeps the stored one; null clears it", () => {
    const base = validateMeeting({ ...BASE, location: "会議室A" });
    expect(validateMeeting({ title: "改" }, base).location).toBe("会議室A");
    expect(validateMeeting({ location: null }, base).location).toBeNull();
  });
});

describe("meeting location through the service", () => {
  it("is written to the Google event, returned, changed by an update and cleared", async () => {
    const { service, calendar, store } = buildMeetings({ roster: roster() });
    const m = await service.create("usr_admin", { ...BASE, location: "渋谷オフィス" });
    expect(m.location).toBe("渋谷オフィス");
    expect(store.meetings.get(m.id)!.location).toBe("渋谷オフィス");
    expect(eventOf(calendar).location).toBe("渋谷オフィス");

    const u = await service.update(m.id, { location: "オンライン" });
    expect(u.location).toBe("オンライン");
    expect(eventOf(calendar).location).toBe("オンライン");

    const c = await service.update(m.id, { location: "" });
    expect(c.location).toBeNull();
    expect(eventOf(calendar).location).toBeNull();
  });

  it("an update of another field does not touch the location in Google", async () => {
    const { service, calendar } = buildMeetings({ roster: roster() });
    const m = await service.create("usr_admin", { ...BASE, location: "渋谷オフィス" });
    eventOf(calendar).location = "Google で直した場所";
    await service.update(m.id, { title: "新しい名前" });
    expect(eventOf(calendar).location).toBe("Google で直した場所");
  });

  it("the sync pulls a location edited in Google Calendar", async () => {
    const { service, calendar, store } = buildMeetings({ roster: roster() });
    const m = await service.create("usr_admin", BASE);
    expect(m.location).toBeNull();
    eventOf(calendar).location = "新宿";
    await service.sync();
    expect(store.meetings.get(m.id)!.location).toBe("新宿");
  });
});

describe("list: sync status", () => {
  it("is running (pausedUntil null) normally", async () => {
    const { service } = buildMeetings({ roster: roster(), now: () => NOW });
    expect((await service.list()).sync).toEqual({ pausedUntil: null });
  });

  it("reports when the Google usage limit pause ends, and drops it once over", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const syncState = createInMemorySyncState();
    const clock = { iso: NOW };
    const { service } = buildMeetings({ roster: roster(), syncState, now: () => clock.iso });
    const err = new GoogleQuotaError("calendar", "quotaExceeded", "Calendar usage limits exceeded.", "events.insert");
    const until = Date.parse(NOW) + QUOTA_PAUSE_MS;
    await syncState.pause(Date.parse(NOW), until);
    expect(err.reason).toBe("quotaExceeded");

    expect((await service.list()).sync).toEqual({ pausedUntil: new Date(until).toISOString() });
    // The create is refused (409) while paused, as before.
    await expect(service.create("usr_admin", BASE)).rejects.toMatchObject({ details: { reason: "quota_paused" } });

    clock.iso = new Date(until + 1).toISOString();
    expect((await service.list()).sync).toEqual({ pausedUntil: null });
  });
});
