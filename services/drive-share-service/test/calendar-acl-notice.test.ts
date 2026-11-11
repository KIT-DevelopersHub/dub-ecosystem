// The "calendar shared with you" mail goes out once per member per calendar: re-syncs, repairs,
// re-shares after leaving and retries insert with sendNotifications=false (or not at all).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMockCalendarClient } from "../src/calendar-mock-client";
import type { CalendarClient } from "../src/google/calendar-client";
import { GoogleQuotaError } from "../src/drive-client";
import { createInMemorySyncState } from "../src/meeting-sync-state";
import { ACL_FULL_CHECK_MS, ACL_RETRY_WAIT_MS, QUOTA_PAUSE_MS } from "../src/meetings-service";
import type { ActiveUser } from "../src/role-membership";
import { buildMeetings, fakeRoster } from "./helpers";

const member = (x: string): ActiveUser => ({ id: `usr_${x}`, email: `${x}@dub.example`, name: x, roleIds: ["role_dev"] });
const BASE = { title: "定例", targetId: "role_dev", startsAt: "2026-10-20T10:00:00.000Z", durationMinutes: 60, recurrence: "weekly" };
const T0 = Date.parse("2026-10-14T00:00:00.000Z");
const A = "a@dub.example";

type Fail = { before?: boolean; err: Error };

function setup(users: ActiveUser[] = ["a", "b"].map(member)) {
  const inner = createMockCalendarClient();
  const inserts: { email: string; notify: boolean }[] = [];
  /** insertAcl failure for one address: before Google acts, or after it shared (and mailed). */
  const failing = new Map<string, Fail>();
  const calendar: CalendarClient = {
    ...inner,
    async insertAcl(calendarId, email, opts) {
      inserts.push({ email, notify: opts?.sendNotifications === true });
      const f = failing.get(email);
      if (f?.before) throw f.err;
      const rule = await inner.insertAcl(calendarId, email, opts);
      if (f) throw f.err;
      return rule;
    },
  };
  const clock = { ms: T0 };
  const people = { users };
  const roster = { ...fakeRoster({}, { role_dev: "開発" }, users), listActiveUsers: async () => people.users };
  const built = buildMeetings({ roster, calendar, syncState: createInMemorySyncState(), now: () => new Date(clock.ms).toISOString() });
  const syncAt = async (at: number) => {
    clock.ms = at;
    inserts.length = 0;
    return built.service.sync({ system: true });
  };
  /** Share mails Google sent to `email`, over the whole test. */
  const mails = (email: string) => inner.state.notices.filter((n) => n.endsWith(` ${email}`)).length;
  return { ...built, inner, inserts, failing, people, syncAt, mails };
}

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

describe("calendar share mail", () => {
  it("first share notifies", async () => {
    const { service, syncAt, inserts, mails } = setup();
    await service.create("usr_admin", BASE);
    await syncAt(T0);
    expect(inserts).toEqual([
      { email: A, notify: true },
      { email: "b@dub.example", notify: true },
    ]);
    expect(mails(A)).toBe(1);
  });

  it("a re-sync skips existing shares: no insert, no mail", async () => {
    const { service, syncAt, inserts, mails, store } = setup();
    await service.create("usr_admin", BASE);
    await syncAt(T0);
    await syncAt(T0 + ACL_FULL_CHECK_MS); // the daily full check reads Google again
    await syncAt(T0 + 2 * ACL_FULL_CHECK_MS);
    expect(inserts).toEqual([]);
    expect(mails(A)).toBe(1);
    expect(store.acl.filter((r) => r.email === A)).toHaveLength(1);
  });

  it("a share removed in Google is repaired silently", async () => {
    const { service, syncAt, inserts, mails, inner } = setup();
    await service.create("usr_admin", BASE);
    await syncAt(T0);
    for (const c of inner.state.calendars.values()) c.acl = c.acl.filter((r) => r.email !== A);
    await syncAt(T0 + ACL_FULL_CHECK_MS);
    expect(inserts).toEqual([{ email: A, notify: false }]);
    expect(mails(A)).toBe(1);
  });

  it("leaving and rejoining the role re-shares without a second mail", async () => {
    const { service, syncAt, inserts, mails, people, store } = setup();
    await service.create("usr_admin", BASE);
    await syncAt(T0);
    people.users = [member("b")];
    await syncAt(T0 + 60_000);
    expect(store.acl.map((r) => r.email)).toEqual(["b@dub.example"]);
    people.users = ["a", "b"].map(member);
    await syncAt(T0 + 120_000);
    expect(inserts).toEqual([{ email: A, notify: false }]);
    expect(mails(A)).toBe(1);
  });

  it("a retry after a failure that may have mailed does not notify again", async () => {
    const { service, syncAt, inserts, mails, failing } = setup();
    await service.create("usr_admin", BASE);
    failing.set(A, { before: true, err: new Error("backend error") });
    await syncAt(T0);
    expect(inserts.filter((i) => i.email === A)).toEqual([{ email: A, notify: true }]);

    failing.clear();
    await syncAt(T0 + ACL_RETRY_WAIT_MS);
    expect(inserts).toEqual([{ email: A, notify: false }]);
    expect(mails(A)).toBeLessThanOrEqual(1);
  });

  it("an insert that shared and mailed but errored is not inserted again", async () => {
    const { service, syncAt, inserts, mails, failing } = setup();
    await service.create("usr_admin", BASE);
    failing.set(A, { err: new Error("connection reset") });
    await syncAt(T0);
    failing.clear();
    await syncAt(T0 + ACL_RETRY_WAIT_MS);
    expect(inserts).toEqual([]); // Google already lists the share
    expect(mails(A)).toBe(1);
  });

  it("a limit (nothing mailed) keeps the first notice for the retry", async () => {
    const { service, syncAt, inserts, mails, failing } = setup();
    await service.create("usr_admin", BASE);
    failing.set(A, { before: true, err: new GoogleQuotaError("calendar", "quotaExceeded") });
    await syncAt(T0);
    expect(mails(A)).toBe(0);

    failing.clear();
    await syncAt(T0 + QUOTA_PAUSE_MS);
    expect(inserts.filter((i) => i.email === A)).toEqual([{ email: A, notify: true }]);
    expect(mails(A)).toBe(1);
  });
});
