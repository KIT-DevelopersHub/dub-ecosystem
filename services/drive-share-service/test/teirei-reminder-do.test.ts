// TeireiReminderDO: 毎日 12:00 (JST) のアラーム。cron ではなく DO のアラームで動く。
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";

const wiring = vi.hoisted(() => ({ runDue: vi.fn() }));
vi.mock("../src/teirei-reminder-wiring", () => ({
  buildReminderService: async () => ({ runDue: wiring.runDue }),
}));

import { nextNoonJst, TeireiReminderDO } from "../src/teirei-reminder-do";

const MIN = 60 * 1000;
const ms = (iso: string) => Date.parse(iso);

function fakeState() {
  let alarm: number | null = null;
  return {
    alarm: () => alarm,
    state: { storage: { getAlarm: async () => alarm, setAlarm: async (at: number) => void (alarm = at) } },
  };
}

describe("nextNoonJst", () => {
  it("is the next 12:00 JST (= 03:00Z), strictly after now", () => {
    expect(nextNoonJst(ms("2026-12-21T02:59:00Z"))).toBe(ms("2026-12-21T03:00:00Z"));
    expect(nextNoonJst(ms("2026-12-21T03:00:00Z"))).toBe(ms("2026-12-22T03:00:00Z"));
    expect(nextNoonJst(ms("2026-12-20T20:00:00Z"))).toBe(ms("2026-12-21T03:00:00Z")); // 12/21 05:00 JST
    expect(nextNoonJst(ms("2026-12-21T14:59:00Z"))).toBe(ms("2026-12-22T03:00:00Z")); // 12/21 23:59 JST
  });
});

describe("TeireiReminderDO", () => {
  beforeEach(() => {
    wiring.runDue.mockReset().mockResolvedValue({ sent: 0, failed: 0, retry: false });
  });
  const build = () => {
    const fake = fakeState();
    return { fake, dob: new TeireiReminderDO(fake.state as never, {} as Env) };
  };

  it("a kick arms the alarm at the next noon, and leaves a pending one alone", async () => {
    const { fake, dob } = build();
    const at = await dob.ensureAlarm();
    expect(at).toBe(nextNoonJst(Date.now()));
    expect(fake.alarm()).toBe(at);
    fake.state.storage.setAlarm(Date.now() + 5 * MIN);
    const pending = fake.alarm();
    await dob.ensureAlarm();
    expect(fake.alarm()).toBe(pending);
  });

  it("re-arms an overdue alarm instead of leaving it", async () => {
    const { fake, dob } = build();
    await fake.state.storage.setAlarm(Date.now() - 60 * MIN);
    await dob.ensureAlarm();
    expect(fake.alarm()).toBe(nextNoonJst(Date.now()));
  });

  it("each alarm runs the due reminders and waits for the next day", async () => {
    const { fake, dob } = build();
    await dob.alarm();
    expect(wiring.runDue).toHaveBeenCalledOnce();
    expect(fake.alarm()).toBe(nextNoonJst(Date.now()));
  });

  it("a transient failure comes back in 10 minutes; a throw too; the daily loop survives either", async () => {
    const { fake, dob } = build();
    wiring.runDue.mockResolvedValueOnce({ sent: 0, failed: 1, retry: true });
    await dob.alarm();
    expect((fake.alarm() as number) - Date.now()).toBeLessThanOrEqual(10 * MIN);
    expect((fake.alarm() as number) - Date.now()).toBeGreaterThan(9 * MIN);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    wiring.runDue.mockRejectedValueOnce(new Error("d1 down"));
    await dob.alarm();
    expect((fake.alarm() as number) - Date.now()).toBeLessThanOrEqual(10 * MIN);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
