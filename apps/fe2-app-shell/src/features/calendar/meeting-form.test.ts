import { describe, expect, it } from "vitest";
import type { meeting } from "@dub/types";
import {
  emptyMeetingForm,
  isMeetingTargetVisible,
  meetingFormForTab,
  meetingFormFromDraft,
  meetingPausedText,
  parseMeetingTargetChoices,
  toMeetingRequest,
  validateMeetingForm,
  type MeetingFormValues,
  isMeetingVisible,
  targetFromValue,
  targetValue,
} from "./meeting-form";

const valid: MeetingFormValues = {
  title: "  全体定例 ",
  targets: [{ kind: "all", id: "all" }],
  date: "2026-10-19",
  time: "21:00",
  durationMinutes: 60,
  recurrence: "weekly",
  until: "",
  description: "",
  location: "",
  trackAttendance: false,
};

describe("validateMeetingForm", () => {
  it("accepts a complete form", () => {
    expect(validateMeetingForm(valid)).toEqual({});
  });

  it("flags missing title / target / date / time", () => {
    const e = validateMeetingForm({ ...valid, title: " ", targets: [], date: "", time: "" });
    expect(Object.keys(e).sort()).toEqual(["date", "targets", "time", "title"]);
  });

  it("rejects an end date before the start, only when repeating", () => {
    expect(validateMeetingForm({ ...valid, until: "2026-10-01" }).until).toBeDefined();
    expect(validateMeetingForm({ ...valid, recurrence: "none", until: "2026-10-01" }).until).toBeUndefined();
  });
});

describe("toMeetingRequest", () => {
  it("sends startsAt as the UTC instant of the JST date + time", () => {
    expect(toMeetingRequest(valid)).toEqual({
      title: "全体定例",
      description: null,
      location: null,
      targets: [{ kind: "all", id: "all" }],
      targetId: "all",
      startsAt: "2026-10-19T12:00:00.000Z",
      durationMinutes: 60,
      recurrence: "weekly",
      until: null,
      trackAttendance: false,
    });
  });

  it("sends every target, plus the legacy targetId of the calendar (none for people only)", () => {
    const body = toMeetingRequest({ ...valid, targets: [{ kind: "person", id: "usr_a" }, { kind: "role", id: "role_dev" }] });
    expect(body.targets).toEqual([{ kind: "person", id: "usr_a" }, { kind: "role", id: "role_dev" }]);
    expect(body.targetId).toBe("role_dev");
    expect("targetId" in toMeetingRequest({ ...valid, targets: [{ kind: "person", id: "usr_a" }] })).toBe(false);
  });

  it("carries 定例として出席を取る", () => {
    expect(toMeetingRequest({ ...valid, trackAttendance: true }).trackAttendance).toBe(true);
  });

  it("keeps until only for repeating meetings", () => {
    expect(toMeetingRequest({ ...valid, until: "2026-12-31" }).until).toBe("2026-12-31");
    expect(toMeetingRequest({ ...valid, recurrence: "none", until: "2026-12-31" }).until).toBeNull();
  });

  it("an early-morning JST start lands on the previous UTC day", () => {
    expect(toMeetingRequest({ ...valid, date: "2026-10-20", time: "08:00" }).startsAt).toBe("2026-10-19T23:00:00.000Z");
  });

  it("new form defaults to 全体 / 21:00 / 60 min / 毎週 on today's JST date", () => {
    const f = emptyMeetingForm(new Date("2026-10-13T16:00:00Z")); // 10/14 01:00 JST
    expect(f).toMatchObject({ targets: [{ kind: "all", id: "all" }], time: "21:00", durationMinutes: 60, recurrence: "weekly", date: "2026-10-14" });
  });
});

describe("meetingFormFromDraft", () => {
  const draft = { title: "  統括定例  ", description: "メモ", label: "personal", startDate: "2026-11-02", startTime: "19:00", endTime: "20:00" };
  it("carries title / date / time / memo and the chosen 繰り返し (target 全体)", () => {
    expect(meetingFormFromDraft(draft, "biweekly")).toMatchObject({
      title: "統括定例",
      description: "メモ",
      date: "2026-11-02",
      time: "19:00",
      durationMinutes: 60,
      recurrence: "biweekly",
      targets: [{ kind: "all", id: "all" }],
      until: "",
    });
  });
  it("a role label that is a meeting target becomes the target", () => {
    const targets: meeting.MeetingTarget[] = [{ id: "role_lead", name: "統括", memberCount: 2, isMine: true }];
    expect(meetingFormFromDraft({ ...draft, label: "role_lead" }, "weekly", targets).targets).toEqual([{ kind: "role", id: "role_lead" }]);
    expect(meetingFormFromDraft({ ...draft, label: "role_gone" }, "weekly", targets).targets).toEqual([{ kind: "all", id: "all" }]);
  });
  it("snaps the length to the nearest 所要時間 option", () => {
    expect(meetingFormFromDraft({ ...draft, endTime: "19:50" }, "weekly").durationMinutes).toBe(45);
    expect(meetingFormFromDraft({ ...draft, endTime: "23:00" }, "weekly").durationMinutes).toBe(120);
  });
});

describe("meetingFormForTab", () => {
  it("starts from the former 「ミーティングを設定」 defaults, keeping the title and day", () => {
    expect(meetingFormForTab({ title: " 打ち合わせ ", startDate: "2026-12-03" })).toEqual({
      ...emptyMeetingForm(),
      title: "打ち合わせ",
      date: "2026-12-03",
    });
    expect(meetingFormForTab({ title: "", startDate: "" })).toMatchObject({
      targets: [{ kind: "all", id: "all" }],
      date: emptyMeetingForm().date,
      time: "21:00",
      durationMinutes: 60,
      recurrence: "weekly",
    });
  });
});

describe("表示するカレンダー filter", () => {
  const targets: meeting.MeetingTarget[] = [
    { id: "all", name: "全体", memberCount: 9, isMine: false },
    { id: "role_lead", name: "統括", memberCount: 2, isMine: true },
    { id: "role_member", name: "member", memberCount: 4, isMine: false },
  ];

  const visible = (choices: Record<string, boolean>, t: typeof targets | null | "error" = targets) =>
    ["all", "role_lead", "role_member", "role_gone"].filter((id) => isMeetingTargetVisible(id, choices, t));

  it("defaults to 全体 (always) + the caller's own targets; a deleted role stays visible", () => {
    expect(visible({})).toEqual(["all", "role_lead", "role_gone"]);
  });

  it("an explicit choice wins over the default, and new targets fall back to the default", () => {
    expect(visible({ all: false, role_member: true })).toEqual(["role_lead", "role_member", "role_gone"]);
  });

  it("while targets load only 全体 / chosen ones show (nothing flashes then vanishes); on error all show", () => {
    expect(visible({}, null)).toEqual(["all"]);
    expect(visible({ role_lead: true }, null)).toEqual(["all", "role_lead"]);
    expect(visible({}, "error")).toEqual(["all", "role_lead", "role_member", "role_gone"]);
  });

  it("a target the caller made meetings for shows by default, even if not theirs (unless unticked)", () => {
    const mine = new Set(["role_member"]);
    const ids = ["all", "role_lead", "role_member"];
    expect(ids.filter((id) => isMeetingTargetVisible(id, {}, targets, mine))).toEqual(ids);
    expect(ids.filter((id) => isMeetingTargetVisible(id, {}, null, mine))).toEqual(["all", "role_member"]);
    expect(isMeetingTargetVisible("role_member", { role_member: false }, targets, mine)).toBe(false);
  });

  it("parses only boolean choices", () => {
    expect(parseMeetingTargetChoices({ a: true, b: "x", c: false })).toEqual({ a: true, c: false });
    expect(parseMeetingTargetChoices(["a"])).toEqual({});
    expect(parseMeetingTargetChoices(null)).toEqual({});
  });
});

describe("isMeetingVisible / chip values", () => {
  const m = (targets: meeting.MeetingTargetInfo[], createdBy = "usr_other") =>
    ({ targetId: "x", targetName: "", targets, createdBy }) as unknown as meeting.Meeting;
  it("shows a meeting when any role target is shown; a member target only for that member or its maker", () => {
    const shown = (id: string) => id === "role_b";
    expect(isMeetingVisible(m([{ kind: "role", id: "role_a", name: "" }, { kind: "role", id: "role_b", name: "" }]), shown, "me")).toBe(true);
    expect(isMeetingVisible(m([{ kind: "role", id: "role_a", name: "" }]), shown, "me")).toBe(false);
    expect(isMeetingVisible(m([{ kind: "person", id: "me", name: "" }]), shown, "me")).toBe(true);
    expect(isMeetingVisible(m([{ kind: "person", id: "usr_x", name: "" }]), shown, "me")).toBe(false);
    expect(isMeetingVisible(m([{ kind: "person", id: "usr_x", name: "" }], "me"), shown, "me")).toBe(true);
  });
  it("round-trips a chip value", () => {
    expect(targetFromValue(targetValue({ kind: "person", id: "usr:a@b" }))).toEqual({ kind: "person", id: "usr:a@b" });
    expect(targetFromValue("team:x")).toBeNull();
  });
});

describe("location (場所)", () => {
  it("is optional, trimmed into the request, and null when empty (so an edit clears it)", () => {
    expect(validateMeetingForm({ ...valid, location: "" })).toEqual({});
    expect(toMeetingRequest({ ...valid, location: "  渋谷オフィス 3F " }).location).toBe("渋谷オフィス 3F");
    expect(toMeetingRequest({ ...valid, location: "   " }).location).toBeNull();
  });
  it("rejects more than 500 characters", () => {
    expect(validateMeetingForm({ ...valid, location: "あ".repeat(501) }).location).toBeDefined();
    expect(validateMeetingForm({ ...valid, location: "あ".repeat(500) }).location).toBeUndefined();
  });
  it("an existing meeting fills the form (null reads as empty)", () => {
    expect(emptyMeetingForm().location).toBe("");
  });
});

describe("meetingPausedText", () => {
  it("names the JST time the pause ends", () => {
    // 2026-10-14T09:30Z = 10/14 18:30 JST
    expect(meetingPausedText("2026-10-14T09:30:00.000Z")).toContain("10/14 18:30（日本時間）まで");
  });
});
