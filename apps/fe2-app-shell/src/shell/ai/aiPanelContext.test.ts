import { describe, it, expect } from "vitest";
import type { NavEntry } from "../../modules/types.tsx";
import { eventIdFromPathname, resolveAiPanelTarget } from "./aiPanelContext.ts";
import { pickAiPanelSender } from "./aiChatSender.ts";
import type { EventApi } from "@dub/fe3-event-action";

const NAV: NavEntry[] = [
  { label: "イベント", path: "/events", icon: "calendar", order: 10 },
  { label: "メール", path: "/mail", icon: "inbox", order: 20 },
];

describe("aiPanelContext", () => {
  it("reads the event id from /events/<id>… but not from /events or /events/list", () => {
    expect(eventIdFromPathname("/events/evt_1")).toBe("evt_1");
    expect(eventIdFromPathname("/events/evt_1/tasks/gantt")).toBe("evt_1");
    expect(eventIdFromPathname("/events")).toBeNull();
    expect(eventIdFromPathname("/events/list")).toBeNull();
  });

  it("the URL event wins; the events hub and home use the selected event; other apps show the app", () => {
    expect(resolveAiPanelTarget("/events/evt_1", NAV, "evt_2")).toEqual({ kind: "event", eventId: "evt_1" });
    expect(resolveAiPanelTarget("/events", NAV, "evt_2")).toEqual({ kind: "event", eventId: "evt_2" });
    expect(resolveAiPanelTarget("/", NAV, "evt_2")).toEqual({ kind: "event", eventId: "evt_2" });
    expect(resolveAiPanelTarget("/", NAV, null)).toEqual({ kind: "home" });
    expect(resolveAiPanelTarget("/mail/inbox", NAV, "evt_2")).toEqual({ kind: "app", label: "メール" });
    expect(resolveAiPanelTarget("/unknown", NAV, null)).toEqual({ kind: "home" });
  });
});

describe("aiChatSender", () => {
  const calls: unknown[] = [];
  const eventApi = {
    askAssistant: (req: unknown) => {
      calls.push(req);
      return Promise.resolve({ status: "answered", answer: "a", sources: [] });
    },
  } as unknown as EventApi;
  it("sends nothing while the AI panel is closed, or without an API client", () => {
    expect(pickAiPanelSender({ kind: "event", eventId: "evt_1" }, eventApi, false)).toBeUndefined();
    expect(pickAiPanelSender({ kind: "home" }, undefined, true)).toBeUndefined();
  });
  it("every screen goes to the shared question API with only the screen's name (no ids / titles)", async () => {
    calls.length = 0;
    for (const target of [{ kind: "event", eventId: "evt_1" }, { kind: "app", label: "タスク" }, { kind: "home" }] as const) {
      const send = pickAiPanelSender(target, eventApi, true);
      await expect(send!("使い方は？")).resolves.toMatchObject({ status: "answered" });
    }
    expect(calls).toEqual([
      { question: "使い方は？", screen: "イベント" },
      { question: "使い方は？", screen: "タスク" },
      { question: "使い方は？", screen: "ホーム" },
    ]);
  });
});
