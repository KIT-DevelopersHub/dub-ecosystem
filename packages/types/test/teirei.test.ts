import { describe, expect, it } from "vitest";
import { teirei } from "../src";

const settings = { title: "全体定例", weekday: 1, startTime: "20:00", location: "Lab2 206", url: "" };

describe("teirei", () => {
  it("builds the event-scoped paths", () => {
    expect(teirei.meetingsPath("evt 1")).toBe("/events/evt%201/teirei");
    expect(teirei.sessionsPath("evt_1", "mtg_1", "ses_1")).toBe("/events/evt_1/teirei/mtg_1/sessions/ses_1");
  });

  it("validates the recurring settings and the first session", () => {
    expect(teirei.parseCreateMeeting({ ...settings, title: " 全体定例 ", firstNumber: 17, firstDate: "2026-12-07" })).toEqual({
      ok: true,
      value: { ...settings, firstNumber: 17, firstDate: "2026-12-07" },
    });
    const bad = teirei.parseCreateMeeting({ title: "", weekday: 7, startTime: "25:00", url: "javascript:x", firstNumber: 0, firstDate: "2026-02-30" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.map((e) => e.field)).toEqual(["title", "weekday", "startTime", "url", "firstNumber", "firstDate"]);
  });

  it("finds the next meeting day (same weekday = one week later)", () => {
    expect(teirei.nextMeetingDate("2026-11-30", 1)).toBe("2026-12-07"); // 月 → 次の月
    expect(teirei.nextMeetingDate("2026-12-02", 1)).toBe("2026-12-07"); // 水 → 月
    expect(teirei.formatSessionDate("2026-11-30", "20:05")).toBe("2026/11/30 (月) 20:05");
  });

  it("copies the previous session: headings stay, repeating items stay, open homework is carried", () => {
    const prev = teirei.defaultContent();
    prev.sections[1]!.items = [{ id: "n1", text: "Lab2 は 206, 207 両方借りる", note: "" }];
    prev.sections[4]!.items[0]!.note = "目標 120 万";
    prev.attendees = [{ id: "a1", name: "高岡", status: "present" }];
    prev.decisions = [{ id: "d1", text: "前夜祭あり" }];
    prev.homework = [
      { id: "h1", text: "会場の見積もり", assignee: "当日運営", due: "2026-12-05", done: false, fromNumber: null },
      { id: "h2", text: "済んだ宿題", assignee: "", due: null, done: true, fromNumber: null },
    ];
    prev.carriedHomework = [
      { id: "h0", text: "前々回から", assignee: "", due: null, done: false, fromNumber: 14 },
      { id: "hx", text: "確認できた", assignee: "", due: null, done: true, fromNumber: 14 },
    ];
    const next = teirei.nextSessionContent({ number: 16, content: prev });
    expect(next.sections.map((s) => s.title)).toEqual(prev.sections.map((s) => s.title));
    expect(next.sections[1]!.items).toEqual([]); // 連絡事項は毎回書き直す
    expect(next.sections[4]!.items.map((i) => i.text)).toContain("スポンサー"); // チーム一覧は残る
    expect(next.sections[4]!.items[0]!.note).toBe("");
    expect(next.attendees).toEqual([{ id: "a1", name: "高岡", status: "unknown" }]);
    expect(next.decisions).toEqual([]);
    expect(next.homework).toEqual([]);
    expect(next.carriedHomework.map((h) => [h.id, h.fromNumber])).toEqual([["h0", 14], ["h1", 16]]);
  });

  it("splits a session into presentation pages", () => {
    const content = teirei.defaultContent();
    content.carriedHomework = [{ id: "h1", text: "見積もり", assignee: "", due: null, done: false, fromNumber: 15 }];
    content.decisions = [{ id: "d1", text: "前夜祭あり" }];
    const slides = teirei.presentationSlides(settings, { number: 16, date: "2026-11-30", content });
    expect(slides[0]).toEqual({ kind: "cover", title: "第16回 全体定例", subtitle: "2026/11/30 (月) 20:00 / Lab2 206" });
    expect(slides[1]).toMatchObject({ kind: "agenda" });
    expect(slides.map((s) => s.kind).slice(-2)).toEqual(["homeworkCheck", "wrapup"]);
    expect(slides).toHaveLength(2 + content.sections.length + 2);
  });

  it("validates session content and rejects broken ids / dates", () => {
    const ok = teirei.parseUpdateSession({ date: "2026-12-07", content: teirei.defaultContent(), expectedVersion: 1 });
    expect(ok.ok).toBe(true);
    const bad = teirei.parseUpdateSession({ date: "x", content: { sections: [{ id: "", title: "t" }], homework: [{ id: "h", due: "tomorrow" }] }, expectedVersion: -1 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.map((e) => e.field)).toEqual(["content.sections[0].id", "content.homework[0].due", "date", "expectedVersion"]);
  });
});
