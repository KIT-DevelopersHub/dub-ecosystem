// #880: タスク = ONE app (カンバン + ガント) with ONE launcher tile and ONE permission
// (app:tasks:view). The tile opens /tasks, which reopens the last view; 「ガント」 finds it.
import { describe, it, expect, vi } from "vitest";
import type { identity } from "@dub/types";
import { buildPaletteCommands, toLauncherItems } from "./AppShellLayout.tsx";
import type { NavEntry } from "../modules/types.tsx";

const TILE: NavEntry = {
  label: "タスク",
  path: "/tasks",
  icon: "check-square",
  order: 20,
  appId: "tasks",
  requiredPermissions: ["task:read", "app:tasks:view"],
  aliasPaths: ["/me/tasks", "/gantt"],
  keywords: ["gantt", "ガント", "ガントチャート", "カンバン", "マイタスク"],
};

const canWith = (keys: string[]) => (p: identity.PermissionKey) => keys.includes(p);

describe("launcher x タスク tile", () => {
  it("app:tasks:view: one item that opens /tasks", () => {
    const items = toLauncherItems([TILE], canWith(["task:read", "app:tasks:view"]));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "/tasks", label: "タスク", href: "/tasks" });
  });

  it("the retired ガント key alone opens nothing (identity/0043 moved it to app:tasks:*)", () => {
    expect(toLauncherItems([TILE], canWith(["task:read", "app:gantt:view"]))).toHaveLength(0);
  });

  it("greyed only when the current event does not use タスク", () => {
    const all = canWith(["task:read", "app:tasks:view"]);
    expect(toLauncherItems([TILE], all, new Set(["events", "tasks"]))[0]?.disabled).toBeFalsy();
    expect(toLauncherItems([TILE], all, new Set(["events"]))[0]?.disabled).toBe(true);
  });

  it("palette: one command, findable by ガント / gantt, runs to /tasks", () => {
    const onNavigate = vi.fn();
    const apps = buildPaletteCommands([TILE], canWith(["task:read", "app:tasks:view"]), { onNavigate }).filter(
      (c) => c.group === "アプリ",
    );
    expect(apps).toHaveLength(1);
    expect(apps[0]?.keywords).toEqual(expect.arrayContaining(["gantt", "ガント", "tasks"]));
    apps[0]?.run();
    expect(onNavigate).toHaveBeenCalledWith("/tasks");
  });
});
