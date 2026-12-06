// #880: マイタスク・ガント = ONE launcher tile standing for two apps (tasks + merged gantt).
// The tile shows when the viewer can open either app, opens the one they can use, and is
// greyed for the current event only when the event uses neither.
import { describe, it, expect, vi } from "vitest";
import type { identity } from "@dub/types";
import { buildPaletteCommands, toLauncherItems } from "./AppShellLayout.tsx";
import type { NavEntry } from "../modules/types.tsx";

const TILE: NavEntry = {
  label: "マイタスク・ガント",
  path: "/me/tasks",
  icon: "check-square",
  order: 20,
  appId: "tasks",
  requiredPermissions: ["task:read", "app:tasks:view"],
  merged: {
    label: "ガントチャート",
    path: "/gantt",
    icon: "clock",
    order: 21,
    appId: "gantt",
    requiredPermissions: ["task:read", "app:gantt:view"],
  },
};

const canWith = (keys: string[]) => (p: identity.PermissionKey) => keys.includes(p);
const BOTH = canWith(["task:read", "app:tasks:view", "app:gantt:view"]);

describe("launcher x merged tile (マイタスク・ガント)", () => {
  it("both apps open: one item, lands on カンバン (/me/tasks)", () => {
    const items = toLauncherItems([TILE], BOTH);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "/me/tasks", label: "マイタスク・ガント", href: "/me/tasks" });
    expect(items[0]?.disabled).toBeFalsy();
  });

  it("ガントだけ開けるロール: the tile stays and opens /gantt", () => {
    const items = toLauncherItems([TILE], canWith(["task:read", "app:gantt:view"]));
    expect(items).toHaveLength(1);
    expect(items[0]?.href).toBe("/gantt");
  });

  it("ガントを無効にしたロール: the tile opens /me/tasks", () => {
    const items = toLauncherItems([TILE], canWith(["task:read", "app:tasks:view"]));
    expect(items).toHaveLength(1);
    expect(items[0]?.href).toBe("/me/tasks");
  });

  it("neither app: no tile", () => {
    expect(toLauncherItems([TILE], canWith(["task:read"]))).toHaveLength(0);
  });

  it("event uses only ガント: enabled, opens /gantt; greyed only when the event uses neither", () => {
    const ganttOnly = toLauncherItems([TILE], BOTH, new Set(["events", "gantt"]));
    expect(ganttOnly[0]?.href).toBe("/gantt");
    expect(ganttOnly[0]?.disabled).toBeFalsy();
    const neither = toLauncherItems([TILE], BOTH, new Set(["events"]));
    expect(neither[0]?.disabled).toBe(true);
  });

  it("palette: one command, findable by gantt / ガントチャート, runs to the openable app", () => {
    const onNavigate = vi.fn();
    const apps = buildPaletteCommands([TILE], canWith(["task:read", "app:gantt:view"]), { onNavigate }).filter(
      (c) => c.group === "アプリ",
    );
    expect(apps).toHaveLength(1);
    expect(apps[0]?.keywords).toEqual(expect.arrayContaining(["gantt", "ガントチャート"]));
    apps[0]?.run();
    expect(onNavigate).toHaveBeenCalledWith("/gantt");
  });
});
