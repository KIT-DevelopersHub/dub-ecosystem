import { describe, it, expect } from "vitest";
import { identity, appRegistry } from "@dub/types";
import { groupByApp, COMMON_GROUP_ID } from "../src/lib/appGroups";

const catalog = [...identity.PERMISSION_CATALOG];

describe("appGroups — app-oriented grouping (MECE, APP_MANIFEST-driven)", () => {
  it("is MECE: every non-app capability key appears in exactly one group", () => {
    const groups = groupByApp(catalog);
    const capKeys = catalog.filter((e) => e.domain !== "app").map((e) => e.key);
    const seen = new Map<string, number>();
    for (const g of groups) for (const e of g.entries) seen.set(e.key, (seen.get(e.key) ?? 0) + 1);
    for (const k of capKeys) expect(seen.get(k)).toBe(1); // present, exactly once
    // no stray keys and no per-app ("app") keys leaked into the capability grids
    const totalEntries = groups.reduce((n, g) => n + g.entries.length, 0);
    expect(totalEntries).toBe(capKeys.length);
    expect([...seen.keys()].some((k) => k.startsWith("app:"))).toBe(false);
  });

  it("covers every launcher app exactly once across the groups' app-access rows", () => {
    const groups = groupByApp(catalog);
    const rowIds = groups.flatMap((g) => g.apps.map((r) => r.id)).sort();
    const manifestIds = appRegistry.APP_MANIFEST.map((a) => a.id).sort();
    expect(rowIds).toEqual(manifestIds);
  });

  it("folds each app's capabilities under its app group (no floating domain sections)", () => {
    const groups = groupByApp(catalog);
    const byId = new Map(groups.map((g) => [g.id, g]));
    // イベント group carries the app access row AND the event:* capabilities together.
    const events = byId.get("event")!;
    expect(events.apps.map((r) => r.id)).toContain("events");
    expect(events.entries.map((e) => e.key)).toEqual(["event:read", "event:write", "event:admin"]);
    // タスク・ガント merges the two task-domain apps into one group.
    const task = byId.get("task")!;
    expect(task.apps.map((r) => r.id)).toEqual(["tasks", "gantt"]);
    expect(task.label).toBe("タスク・ガント");
    // 名簿・ロール管理 merges members + participation + admin (identity domain).
    const identityGroup = byId.get("identity")!;
    expect(identityGroup.apps.map((r) => r.id)).toEqual(["members", "participation", "admin"]);
    expect(identityGroup.entries.map((e) => e.key)).toEqual(["identity:read", "identity:admin"]);
  });

  it("collects domains that back no launcher app into one 共通 group", () => {
    const groups = groupByApp(catalog);
    const common = groups.find((g) => g.id === COMMON_GROUP_ID)!;
    expect(common).toBeDefined();
    expect(common.isCommon).toBe(true);
    expect(common.apps).toHaveLength(0);
    const domains = [...new Set(common.entries.map((e) => e.domain))].sort();
    expect(domains).toEqual(["audit", "file", "github", "infra", "webhook"]);
  });

  it("orders groups in launcher order with 共通 last", () => {
    const groups = groupByApp(catalog);
    expect(groups[0]!.id).toBe("event"); // first launcher app (events)
    expect(groups.at(-1)!.id).toBe(COMMON_GROUP_ID); // system bucket trails
  });

  it("labels a single-app group with the launcher tile label", () => {
    const groups = groupByApp(catalog);
    const byId = new Map(groups.map((g) => [g.id, g]));
    expect(byId.get("mail")!.label).toBe("メール");
    expect(byId.get("chat")!.label).toBe("チャット");
    expect(byId.get("drive")!.label).toBe("Drive共有");
  });
});
