import { describe, expect, it } from "vitest";
import { slackBot } from "../src";

describe("slackBot", () => {
  it("builds the event-scoped path", () => {
    expect(slackBot.slackBotsPath("evt 1")).toBe("/chat/events/evt%201/slack-bots");
    expect(slackBot.slackBotsPath("evt_1", "sbot_1")).toBe("/chat/events/evt_1/slack-bots/sbot_1");
  });

  it("normalizes valid input (trims, strips #, never takes eventId from the body)", () => {
    const r = slackBot.parseSlackBotInput({ name: " 告知 ", channelId: "C0ABC", channelName: "#announce", eventId: "ignored", message: " hi " });
    expect(r).toEqual({ ok: true, value: { name: "告知", channelId: "C0ABC", channelName: "announce", message: "hi" } });
  });

  it("reports field errors", () => {
    const r = slackBot.parseSlackBotInput({ name: "", channelId: "general", message: "x".repeat(slackBot.SLACK_BOT_MESSAGE_MAX + 1) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual([
      { field: "name", reason: "required" },
      { field: "channelId", reason: "invalid" },
      { field: "message", reason: "too_long" },
    ]);
  });

  it("substitutes {イベント名} only when an event title is known", () => {
    expect(slackBot.renderSlackBotMessage("{イベント名} と {イベント名}", { eventTitle: "新歓" })).toBe("新歓 と 新歓");
    expect(slackBot.renderSlackBotMessage("{イベント名}", { eventTitle: null })).toBe("{イベント名}");
  });

  it("maps Slack error codes to Japanese messages with a fallback", () => {
    expect(slackBot.slackBotErrorMessage("not_in_channel")).toContain("招待");
    expect(slackBot.slackBotErrorMessage("weird")).toContain("weird");
  });
});
