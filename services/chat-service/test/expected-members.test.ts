import { describe, expect, it } from "vitest";
import { expectedMembers, MAX_PAGES_PER_ROLE, type FetchRosterPage, type RosterUser } from "../src/expected-members";

const u = (id: string, roleIds: string[], status = "active"): RosterUser => ({
  id,
  email: `${id}@example.com`,
  displayName: id.toUpperCase(),
  status,
  roleIds,
});

const fixed = (byRole: Record<string, RosterUser[][]>): FetchRosterPage => async (roleId, cursor) => {
  const pages = byRole[roleId] ?? [[]];
  const i = cursor ? Number(cursor) : 0;
  return { items: pages[i] ?? [], nextCursor: i + 1 < pages.length ? String(i + 1) : null };
};

describe("expectedMembers (T-1167 PR3)", () => {
  it("複数ロールの和集合で、同じ人は1人にまとめる", async () => {
    const f = fixed({ r1: [[u("a", ["r1", "r2"]), u("b", ["r1"])]], r2: [[u("a", ["r1", "r2"]), u("c", ["r2"])]] });
    const out = await expectedMembers(["r1", "r2"], f);
    expect(out.map((m) => m.id)).toEqual(["a", "b", "c"]);
    expect(out.find((m) => m.id === "a")?.viaRoleIds).toEqual(["r1", "r2"]);
  });

  it("ページをまたいで最後まで読む", async () => {
    const f = fixed({ r1: [[u("a", ["r1"])], [u("b", ["r1"])], [u("c", ["r1"])]] });
    expect((await expectedMembers(["r1"], f)).map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("scoped だけの人（roleIds に入っていない）は外す", async () => {
    const f = fixed({ r1: [[u("a", ["r1"]), u("scoped", ["other"])]] });
    expect((await expectedMembers(["r1"], f)).map((m) => m.id)).toEqual(["a"]);
  });

  it("active でない人は外す", async () => {
    const f = fixed({ r1: [[u("a", ["r1"]), u("gone", ["r1"], "disabled")]] });
    expect((await expectedMembers(["r1"], f)).map((m) => m.id)).toEqual(["a"]);
  });

  it("ロールが空なら空（取りに行かない）", async () => {
    const f: FetchRosterPage = async () => {
      throw new Error("呼ばれないはず");
    };
    expect(await expectedMembers([], f)).toEqual([]);
  });

  it("取れなかったら止める（途中までの結果を返さない・0人と見なさない）", async () => {
    const f: FetchRosterPage = async (roleId) => {
      if (roleId === "r2") throw new Error("boom");
      return { items: [u("a", ["r1"])], nextCursor: null };
    };
    await expect(expectedMembers(["r1", "r2"], f)).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });

  it("応答の形が不正でも止める", async () => {
    const f = (async () => ({ nope: true })) as unknown as FetchRosterPage;
    await expect(expectedMembers(["r1"], f)).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });

  it("nextCursor が終わらなくても上限で止める", async () => {
    let n = 0;
    const f: FetchRosterPage = async () => ({ items: [], nextCursor: String(++n) });
    await expect(expectedMembers(["r1"], f)).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
    expect(n).toBe(MAX_PAGES_PER_ROLE);
  });

  it("ロールが多すぎると 400", async () => {
    const f = fixed({});
    const many = Array.from({ length: 21 }, (_, i) => `r${i}`);
    await expect(expectedMembers(many, f)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });
});
