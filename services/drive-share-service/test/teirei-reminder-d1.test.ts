// The D1 store behind the reminder, run against the REAL 0008 migration in an in-memory SQLite:
// the "already sent" claim is what stops a double post, so its SQL is tested, not just the in-memory twin.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createDbClient } from "@dub/db";
import { createD1ReminderStore, type ReminderConfig } from "../src/teirei-reminder";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function makeStore() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(readFileSync(new URL("../../../infra/d1/migrations/driveshare/0008_teirei_reminders.sql", import.meta.url), "utf8"));
  const d1 = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const api = {
        bind(...b: unknown[]) {
          args = b.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v));
          return api;
        },
        async first<T>() {
          return (raw.prepare(sql).get(...(args as never[])) ?? null) as T | null;
        },
        async all<T>() {
          return { results: raw.prepare(sql).all(...(args as never[])) as T[], success: true, meta: {} };
        },
        async run() {
          const r = raw.prepare(sql).run(...(args as never[]));
          return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid), duration: 0 } };
        },
      };
      return api;
    },
  } as unknown as D1Database;
  return createD1ReminderStore(createDbClient(d1, { namespace: "driveshare", requestId: "t" }));
}

const CONFIG: ReminderConfig = {
  meetingId: "dsm_1", enabled: true, channelId: "C0DUBCONF01", channelName: "dub-conf", senderName: null, message: null, meetUrl: "https://meet.google.com/gjk-fjri-xmy",
  numberBaseDate: "2026-12-14", numberBaseNo: 18, updatedBy: "usr_admin", updatedAt: "2026-12-16T00:00:00.000Z",
};

describe("D1 reminder store", () => {
  it("round-trips a setting (booleans and nulls) and replaces it on save", async () => {
    const s = makeStore();
    expect(await s.get("org_devhub", "dsm_1")).toBeNull();
    await s.put("org_devhub", CONFIG);
    expect(await s.get("org_devhub", "dsm_1")).toEqual(CONFIG);
    await s.put("org_devhub", { ...CONFIG, enabled: false, channelId: "C0OTHER0001" });
    expect(await s.list("org_devhub")).toEqual([{ ...CONFIG, enabled: false, channelId: "C0OTHER0001" }]);
  });

  it("claims a day exactly once; a failed one can be claimed again; a stale 'sending' one too", async () => {
    const s = makeStore();
    const t0 = "2026-12-21T03:00:00.000Z";
    expect(await s.claim("org_devhub", "dsm_1", "2026-12-21", t0, "2026-12-21T02:50:00.000Z")).toBe(true);
    expect(await s.claim("org_devhub", "dsm_1", "2026-12-21", t0, "2026-12-21T02:50:00.000Z")).toBe(false); // 送信中
    await s.markFailed("dsm_1", "2026-12-21", "ratelimited");
    expect(await s.getLog("dsm_1", "2026-12-21")).toMatchObject({ state: "failed", errorCode: "ratelimited" });
    expect(await s.claim("org_devhub", "dsm_1", "2026-12-21", t0, "2026-12-21T02:50:00.000Z")).toBe(true);
    // 古い送信中は引き継ぐ。
    expect(await s.claim("org_devhub", "dsm_1", "2026-12-21", "2026-12-21T03:20:00.000Z", "2026-12-21T03:10:00.000Z")).toBe(true);
    await s.markSent("dsm_1", "2026-12-21", "1700.1", "2026-12-21T03:21:00.000Z");
    expect(await s.getLog("dsm_1", "2026-12-21")).toMatchObject({ state: "sent", slackTs: "1700.1", errorCode: null });
    expect(await s.claim("org_devhub", "dsm_1", "2026-12-21", "2026-12-21T09:00:00.000Z", "2026-12-21T08:00:00.000Z")).toBe(false); // 送ったあとは取れない
    expect(await s.claim("org_devhub", "dsm_1", "2026-12-28", t0, t0)).toBe(true); // 次の週は別
    expect(await s.latestLog("dsm_1")).toMatchObject({ date: "2026-12-28" });
  });
});
