// 定例 Meeting の当日 12:00 (JST) の Slack リマインド (src/teirei-reminder.ts, teirei-reminder-do.ts)。
// Slack には一切出ない: 投稿は fake の ChatPoster が受け取り、中身を確かめるだけ。
import { describe, expect, it, vi } from "vitest";
import type { teirei } from "@dub/types";
import type { identity } from "@dub/types";
import { createApp } from "../src/app";
import type { MeetingRow } from "../src/meetings-store";
import { createInMemoryReminderStore, createReminderService, DEFAULT_TEMPLATE, occurrenceNumber, renderTemplate, type ChatPoster, type ReminderService } from "../src/teirei-reminder";
import { memAuthzHolding, stubGoogleAccount } from "./helpers";

const MEET = "https://meet.google.com/gjk-fjri-xmy";
const CHANNEL = "C0DUBCONF01";
const MEETING_ID = "dsm_weekly";

function weekly(over: Partial<MeetingRow> = {}): MeetingRow {
  return {
    id: MEETING_ID, orgId: "org_devhub", targetId: "all", targets: [{ kind: "all", id: "all" }], accountId: "dga_1", calendarId: "cal_1", googleEventId: "ev_1",
    title: "Dub Conf 全体定例 Meeting", description: null,
    startsAt: "2026-12-21T11:00:00.000Z", // 月 20:00 JST (初回 12/21)
    durationMinutes: 60, recurrence: "weekly", until: null, meetUrl: MEET, htmlLink: null,
    createdBy: "usr_admin", createdAt: "2026-12-16T00:00:00.000Z", updatedAt: "2026-12-16T00:00:00.000Z", syncedAt: null,
    ...over,
  };
}

const at = (jst: string) => new Date(`${jst}+09:00`).toISOString();

function setup(opts: { meetings?: MeetingRow[]; now?: string; docs?: teirei.MeetingDoc[]; folder?: string | null; post?: ChatPoster } = {}) {
  const clock = { now: opts.now ?? at("2026-12-21T12:00:00") };
  const posts: Array<{ channelId: string; text: string; username: string }> = [];
  const post: ChatPoster = opts.post ?? (async (p) => (posts.push(p), { ok: true, ts: `1.${posts.length}` }));
  const store = createInMemoryReminderStore();
  const logs: Array<[string, Record<string, unknown>]> = [];
  const build = (): ReminderService =>
    createReminderService({
      store,
      meetings: async () => opts.meetings ?? [weekly()],
      docs: async () => ({ docs: opts.docs ?? [], settings: new Map(opts.folder ? [[MEETING_ID, { minutesTemplateId: null, slidesTemplateId: null, folderId: opts.folder }]] : []) }),
      post: opts.post ? async (p) => (posts.push(p), opts.post!(p)) : post,
      orgId: "org_devhub",
      now: () => clock.now,
      log: (e, f) => logs.push([e, f]),
    });
  return { svc: build(), build, store, clock, posts, logs };
}

const CONFIG = { channelId: CHANNEL, channelName: "dub-conf", numberBaseDate: "2026-12-14", numberBaseNo: 18 };

describe("renderTemplate", () => {
  it("fills variables, drops lines whose variable is empty, keeps unknown {…}", () => {
    const out = renderTemplate("A {x}\nB {y}\n\nC {z} {unknown}", { x: "1", y: null, z: "3" });
    expect(out).toBe("A 1\n\nC 3 {unknown}");
  });
  it("collapses the blank lines a dropped line leaves", () => {
    expect(renderTemplate("a\n\n{gone}\n\nb", { gone: "" })).toBe("a\n\nb");
  });
});

describe("occurrenceNumber", () => {
  it("counts weeks from the base, and gives up off-cycle / before the base / monthly", () => {
    const c = { numberBaseDate: "2026-12-14", numberBaseNo: 18 };
    expect(occurrenceNumber({ recurrence: "weekly" }, c, "2026-12-21")).toBe(19);
    expect(occurrenceNumber({ recurrence: "weekly" }, c, "2026-12-14")).toBe(18);
    expect(occurrenceNumber({ recurrence: "weekly" }, c, "2027-01-04")).toBe(21);
    expect(occurrenceNumber({ recurrence: "biweekly" }, c, "2026-12-28")).toBe(19);
    expect(occurrenceNumber({ recurrence: "weekly" }, c, "2026-12-22")).toBeNull();
    expect(occurrenceNumber({ recurrence: "weekly" }, c, "2026-12-07")).toBeNull();
    expect(occurrenceNumber({ recurrence: "monthly_weekday" }, c, "2026-12-21")).toBeNull();
    expect(occurrenceNumber({ recurrence: "weekly" }, { numberBaseDate: null, numberBaseNo: null }, "2026-12-21")).toBeNull();
  });
});

describe("message (default template)", () => {
  it("is one post with everything: @channel, the date, 第19回, the time, the Meet URL, the 出欠 and no leftover {…}", async () => {
    const { svc } = setup();
    await svc.put(MEETING_ID, CONFIG, "usr_admin");
    const p = await svc.preview(MEETING_ID, "2026-12-21");
    expect(p.meetMissing).toBe(false);
    expect(p.text.startsWith("<!channel>\n【 12 / 21 全体定例 Meeting 当日のお知らせ 】")).toBe(true);
    expect(p.text).toContain("本日 12 / 21（月）は第 19 回目の全体ミーティングです");
    expect(p.text).toContain("時間：20:00~21:00 になります。20:00 に始められるように集合お願いします！");
    expect(p.text).toContain(`オンライン：Meet : ${MEET}`);
    expect(p.text).toContain("オフライン参加 → :meow_attention:");
    expect(p.text).toContain("欠席 → 本日 12 / 21 の 18:00 までにスレッドへ連絡お願いします！");
    expect(p.text).not.toMatch(/\{[^}]+\}/);
    // まだ議事録・資料・フォルダが無い週は、その行ごと出ない。
    expect(p.text).not.toContain("議事録：");
    expect(p.text).not.toContain("スライド：");
    expect(p.text).not.toContain("登壇資料のフォルダ：");
  });

  it("links the 議事録 / 資料 of that date and the folder when they exist", async () => {
    const doc = (kind: "minutes" | "slides", fileId: string, date = "2026-12-21") => ({ meetingId: MEETING_ID, date, kind, fileId, name: "n", origin: "blank", createdBy: "u", createdAt: "x" }) as teirei.MeetingDoc;
    const { svc } = setup({ docs: [doc("minutes", "MIN1"), doc("slides", "SLD1"), doc("minutes", "STALE9", "2026-12-14")], folder: "FOLDER1" });
    const { text } = await svc.preview(MEETING_ID, "2026-12-21");
    expect(text).toContain("議事録：https://docs.google.com/document/d/MIN1/edit");
    expect(text).toContain("スライド：https://docs.google.com/presentation/d/SLD1/edit");
    expect(text).toContain("登壇資料のフォルダ：https://drive.google.com/drive/folders/FOLDER1");
    expect(text).not.toContain("STALE9");
  });

  it("takes the Meet URL from the meeting; the setting is only the fallback; none = flagged, line dropped", async () => {
    const fromEvent = setup({ meetings: [weekly({ meetUrl: "https://meet.google.com/aaa-bbbb-ccc" })] });
    await fromEvent.svc.put(MEETING_ID, { ...CONFIG, meetUrl: MEET }, "u");
    expect((await fromEvent.svc.preview(MEETING_ID, "2026-12-21")).text).toContain("https://meet.google.com/aaa-bbbb-ccc");

    const fallback = setup({ meetings: [weekly({ meetUrl: null })] });
    await fallback.svc.put(MEETING_ID, { ...CONFIG, meetUrl: MEET }, "u");
    expect((await fallback.svc.preview(MEETING_ID, "2026-12-21")).text).toContain(`Meet : ${MEET}`);

    const none = setup({ meetings: [weekly({ meetUrl: null })] });
    await none.svc.put(MEETING_ID, CONFIG, "u");
    const p = await none.svc.preview(MEETING_ID, "2026-12-21");
    expect(p).toMatchObject({ meetMissing: true });
    expect(p.text).not.toContain("Meet : ");
  });

  it("uses the stored message when set, and the default template stays valid", async () => {
    const { svc } = setup();
    await svc.put(MEETING_ID, { ...CONFIG, message: "<!channel> {月}/{日} {Meet}" }, "u");
    expect((await svc.preview(MEETING_ID, "2026-12-21")).text).toBe(`<!channel> 12/21 ${MEET}`);
    expect(DEFAULT_TEMPLATE).toContain("{Meet}");
    // 日付を省くと、今日以降で最初の回。
    expect((await svc.preview(MEETING_ID)).date).toBe("2026-12-21");
  });

  it("refuses a date that is not an occurrence", async () => {
    const { svc } = setup();
    await expect(svc.preview(MEETING_ID, "2026-12-22")).rejects.toMatchObject({ status: 400 });
    await expect(svc.preview(MEETING_ID, "nope")).rejects.toMatchObject({ status: 400 });
  });
});

describe("settings", () => {
  it("saves and reads back; rejects a bad channel / Meet URL / half a numbering base", async () => {
    const { svc } = setup();
    expect((await svc.view(MEETING_ID)).config).toBeNull();
    const saved = await svc.put(MEETING_ID, { ...CONFIG, senderName: " 定例 " }, "usr_admin");
    expect(saved.config).toMatchObject({ enabled: true, channelId: CHANNEL, senderName: "定例", numberBaseNo: 18, updatedBy: "usr_admin" });
    for (const bad of [
      { channelId: "general" },
      { channelId: "" },
      { channelId: CHANNEL, meetUrl: "https://example.com/x" },
      { channelId: CHANNEL, numberBaseDate: "2026-12-14" },
      { channelId: CHANNEL, numberBaseDate: "2026-12-14", numberBaseNo: 0 },
      { channelId: CHANNEL, enabled: "yes" },
    ]) await expect(svc.put(MEETING_ID, bad, "u")).rejects.toMatchObject({ status: 400 });
    await expect(svc.put("dsm_gone", CONFIG, "u")).rejects.toMatchObject({ status: 404 });
    // 単発の予定には付けない。
    const once = setup({ meetings: [weekly({ recurrence: "none" })] });
    await expect(once.svc.put(MEETING_ID, CONFIG, "u")).rejects.toMatchObject({ status: 404 });
  });
});

describe("runDue (the alarm)", () => {
  it("posts once at 12:00 JST on the day, to the configured channel, then never again that day", async () => {
    const t = setup({ now: at("2026-12-21T11:59:00") });
    await t.svc.put(MEETING_ID, { ...CONFIG, senderName: "定例リマインド" }, "u");
    expect(await t.svc.runDue()).toEqual({ sent: 0, failed: 0, retry: false }); // 12:00 前
    expect(t.posts).toEqual([]);

    t.clock.now = at("2026-12-21T12:00:00");
    expect(await t.svc.runDue()).toEqual({ sent: 1, failed: 0, retry: false });
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]).toMatchObject({ channelId: CHANNEL, username: "定例リマインド" });
    expect(t.posts[0]!.text).toContain("第 19 回目");

    t.clock.now = at("2026-12-21T12:10:00");
    expect(await t.svc.runDue()).toEqual({ sent: 0, failed: 0, retry: false });
    expect(t.posts).toHaveLength(1);
    expect((await t.svc.view(MEETING_ID)).lastRun).toMatchObject({ date: "2026-12-21", state: "sent", slackTs: "1.1" });
  });

  it("does nothing on a day with no occurrence, once the meeting has started, when disabled, or with no setting", async () => {
    const t = setup();
    expect(await t.svc.runDue()).toMatchObject({ sent: 0 }); // 設定なし
    await t.svc.put(MEETING_ID, CONFIG, "u");
    t.clock.now = at("2026-12-22T12:00:00"); // 火
    expect(await t.svc.runDue()).toMatchObject({ sent: 0 });
    t.clock.now = at("2026-12-14T12:00:00"); // 新しい予定の初回より前の月曜
    expect(await t.svc.runDue()).toMatchObject({ sent: 0 });
    t.clock.now = at("2026-12-21T20:00:00"); // 始まったあと
    expect(await t.svc.runDue()).toMatchObject({ sent: 0 });
    t.clock.now = at("2026-12-28T12:00:00");
    await t.svc.put(MEETING_ID, { ...CONFIG, enabled: false }, "u");
    expect(await t.svc.runDue()).toMatchObject({ sent: 0 });
    expect(t.posts).toEqual([]);
    // 有効に戻すと次の月曜は送る。
    await t.svc.put(MEETING_ID, CONFIG, "u");
    expect(await t.svc.runDue()).toMatchObject({ sent: 1 });
    expect(t.posts[0]!.text).toContain("第 20 回目");
  });

  it("two alarms racing post it once", async () => {
    const t = setup();
    await t.svc.put(MEETING_ID, CONFIG, "u");
    const other = t.build();
    await Promise.all([t.svc.runDue(), other.runDue()]);
    expect(t.posts).toHaveLength(1);
  });

  it("a Slack failure that will not heal is not retried the same day; a transient one is, and then goes out once", async () => {
    let answers: Array<Awaited<ReturnType<ChatPoster>>> = [{ ok: false, error: { code: "channel_not_found", message: "x" } }];
    const t = setup({ post: async () => answers.shift() ?? { ok: true, ts: "9.9" } });
    await t.svc.put(MEETING_ID, CONFIG, "u");
    expect(await t.svc.runDue()).toEqual({ sent: 0, failed: 1, retry: false });
    expect(await t.svc.runDue()).toEqual({ sent: 0, failed: 0, retry: false }); // 直らない失敗は同じ日にやり直さない
    expect((await t.svc.view(MEETING_ID)).lastRun).toMatchObject({ state: "failed", errorCode: "channel_not_found" });

    answers = [{ ok: false, error: { code: "ratelimited", message: "x" } }];
    const flaky = setup({ post: async () => answers.shift() ?? { ok: true, ts: "9.9" } });
    await flaky.svc.put(MEETING_ID, CONFIG, "u");
    expect(await flaky.svc.runDue()).toEqual({ sent: 0, failed: 1, retry: true });
    flaky.clock.now = at("2026-12-21T12:10:00");
    expect(await flaky.svc.runDue()).toEqual({ sent: 1, failed: 0, retry: false });
    expect(await flaky.svc.runDue()).toEqual({ sent: 0, failed: 0, retry: false });
  });

  it("chat-service unreachable (a throw) is retried later and logged", async () => {
    let n = 0;
    const t = setup({
      post: async () => {
        if (n++ === 0) throw new Error("service unavailable");
        return { ok: true, ts: "2.2" };
      },
    });
    await t.svc.put(MEETING_ID, CONFIG, "u");
    expect(await t.svc.runDue()).toEqual({ sent: 0, failed: 1, retry: true });
    expect(t.logs.map(([e]) => e)).toContain("teirei_reminder_error");
    expect(await t.svc.runDue()).toEqual({ sent: 1, failed: 0, retry: false });
  });

  it("takes over a 'sending' claim only once it is stale (the alarm died mid-send)", async () => {
    const t = setup();
    await t.svc.put(MEETING_ID, CONFIG, "u");
    expect(await t.store.claim("org_devhub", MEETING_ID, "2026-12-21", t.clock.now, "0")).toBe(true); // 別のアラームが送信中
    expect(await t.svc.runDue()).toMatchObject({ sent: 0 });
    t.clock.now = at("2026-12-21T12:11:00");
    expect(await t.svc.runDue()).toMatchObject({ sent: 1 });
  });
});

describe("testSend", () => {
  it("posts the rendered text to the channel it is given, with no record, and says when Slack refuses", async () => {
    let refuse = false;
    const t = setup({ post: async () => (refuse ? { ok: false, error: { code: "channel_not_found", message: "m" } } : { ok: true, ts: "1" }) });
    await t.svc.put(MEETING_ID, CONFIG, "u");
    expect(await t.svc.testSend(MEETING_ID, { channelId: "C0TESTONLY1", date: "2026-12-21" })).toEqual({ ok: true });
    expect(t.posts[0]).toMatchObject({ channelId: "C0TESTONLY1" });
    expect((await t.svc.view(MEETING_ID)).lastRun).toBeNull(); // 当日の送信とは別 (二重投稿の記録に入らない)
    refuse = true;
    expect(await t.svc.testSend(MEETING_ID, { channelId: "C0TESTONLY1" })).toMatchObject({ ok: false, error: { code: "channel_not_found" } });
    await expect(t.svc.testSend(MEETING_ID, { channelId: "bad" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("HTTP /meetings/teirei/:id/reminder", () => {
  const H = { "x-dub-user-id": "usr_admin", "content-type": "application/json" };
  function app(keys: identity.PermissionKey[]) {
    const t = setup();
    const kicked = vi.fn(async () => {});
    const a = createApp({
      service: {} as never,
      roleGrants: {} as never,
      googleAccount: stubGoogleAccount(),
      authz: memAuthzHolding(...keys),
      meetings: async () => ({}) as never,
      attendance: () => ({}) as never,
      googleLink: () => ({}) as never,
      reminder: async () => t.svc,
      kickReminder: kicked,
    });
    return { a, kicked, t };
  }
  const path = `/meetings/teirei/${MEETING_ID}/reminder`;

  it("saves behind app:teirei:edit + calendar:meetings_view, kicks the alarm, previews, test-sends", async () => {
    const { a, kicked, t } = app(["app:teirei:view", "app:teirei:edit", "calendar:meetings_view"]);
    const put = await a.request(path, { method: "PUT", headers: H, body: JSON.stringify(CONFIG) });
    expect(put.status).toBe(200);
    expect(kicked).toHaveBeenCalledOnce();
    expect(((await (await a.request(path, { headers: H })).json()) as { config: { channelId: string } }).config.channelId).toBe(CHANNEL);
    const pv = await a.request(`${path}/preview?date=2026-12-21`, { headers: H });
    expect(((await pv.json()) as { text: string }).text).toContain("第 19 回目");
    const test = await a.request(`${path}/test`, { method: "POST", headers: H, body: JSON.stringify({ channelId: "C0TESTONLY1" }) });
    expect(test.status).toBe(200);
    expect(t.posts).toHaveLength(1);
  });

  it("is read-only at 閲覧 and closed without the calendar key", async () => {
    const { a, kicked } = app(["app:teirei:view", "calendar:meetings_view"]);
    expect((await a.request(path, { headers: H })).status).toBe(200);
    expect((await a.request(path, { method: "PUT", headers: H, body: JSON.stringify(CONFIG) })).status).toBe(403);
    expect((await a.request(`${path}/test`, { method: "POST", headers: H, body: JSON.stringify({ channelId: "C0TESTONLY1" }) })).status).toBe(403);
    expect(kicked).not.toHaveBeenCalled();
    const noCal = app(["app:teirei:view", "app:teirei:edit"]);
    expect((await noCal.a.request(path, { headers: H })).status).toBe(403);
  });
});
