import { describe, expect, it } from "vitest";
import { diffMembers, type SlackUserLite } from "../src/slack-sync-diff";

const exp = (id: string, email: string) => ({ id, email, displayName: id, viaRoleIds: ["role_a"] });
const su = (id: string, email: string | undefined, extra: Partial<SlackUserLite> = {}): SlackUserLite => ({
  id,
  profile: email ? { email, display_name: id } : {},
  ...extra,
});

describe("diffMembers", () => {
  it("splits into inBoth / toAdd / outside / unmatched (email is case-insensitive)", () => {
    const d = diffMembers(
      [exp("u1", "A@x.jp"), exp("u2", "b@x.jp"), exp("u3", "c@x.jp")],
      [su("S1", "a@x.jp"), su("S2", "b@x.jp"), su("S9", "z@x.jp")],
      ["S1", "S9"],
    );
    expect(d.inBoth).toBe(1);
    expect(d.toAdd.map((p) => [p.dubUserId, p.slackUserId])).toEqual([["u2", "S2"]]);
    expect(d.unmatched.map((p) => p.dubUserId)).toEqual(["u3"]);
    expect(d.outside.map((p) => p.slackUserId)).toEqual(["S9"]);
  });

  it("ignores bots and deactivated users in the channel; never matches a bot/deleted account by email", () => {
    const d = diffMembers(
      [exp("u1", "a@x.jp")],
      [su("B1", undefined, { is_bot: true }), su("D1", "d@x.jp", { deleted: true }), su("S1", "a@x.jp", { deleted: true })],
      ["B1", "D1"],
    );
    expect(d.outside).toEqual([]);
    expect(d.toAdd).toEqual([]);
    expect(d.unmatched.map((p) => p.dubUserId)).toEqual(["u1"]);
  });

  it("an empty role set means everyone in the channel is outside (reported, not removed)", () => {
    const d = diffMembers([], [su("S1", "a@x.jp")], ["S1"]);
    expect(d).toMatchObject({ inBoth: 0, toAdd: [], unmatched: [] });
    expect(d.outside).toHaveLength(1);
  });
});
