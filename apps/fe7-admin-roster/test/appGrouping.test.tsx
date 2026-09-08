// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { identity } from "@dub/types";
import { PermissionMatrix } from "../src/components/PermissionMatrix";

const catalog = [...identity.PERMISSION_CATALOG];

function setup(selected: identity.PermissionKey[] = [], opts: { disabled?: boolean; locked?: identity.PermissionKey[] } = {}) {
  const onChange = vi.fn();
  render(
    <PermissionMatrix
      catalog={catalog}
      selected={selected}
      onChange={onChange}
      disabled={opts.disabled}
      lockedKeys={opts.locked ?? []}
    />,
  );
  return { onChange };
}

describe("PermissionMatrix — app-oriented grouping", () => {
  it("renders one per-app group per launcher app + one 共通 group, no floating 'アプリのアクセス権' block", () => {
    setup();
    // per-app groups
    for (const id of ["event", "task", "notif", "chat", "mail", "usage", "identity", "drive"]) {
      expect(screen.getByTestId(`fe7-app-group-${id}`)).toBeInTheDocument();
    }
    // trailing system group
    expect(screen.getByTestId("fe7-app-group-common")).toBeInTheDocument();
    // the old standalone per-app block is gone (folded into the groups)
    expect(screen.queryByTestId("fe7-app-access-section")).toBeNull();
  });

  it("nests each app's access row INSIDE its app group (gantt+tasks under タスク・ガント)", () => {
    setup();
    const taskGroup = screen.getByTestId("fe7-app-group-task");
    expect(within(taskGroup).getByTestId("fe7-app-enable-tasks")).toBeInTheDocument();
    expect(within(taskGroup).getByTestId("fe7-app-enable-gantt")).toBeInTheDocument();
    // members + participation + admin all live under the identity group
    const idGroup = screen.getByTestId("fe7-app-group-identity");
    expect(within(idGroup).getByTestId("fe7-app-enable-members")).toBeInTheDocument();
    expect(within(idGroup).getByTestId("fe7-app-enable-participation")).toBeInTheDocument();
    expect(within(idGroup).getByTestId("fe7-app-enable-admin")).toBeInTheDocument();
  });

  it("folds the capability toggles into the SAME group as the app (event:admin under イベント)", () => {
    setup();
    const eventGroup = screen.getByTestId("fe7-app-group-event");
    expect(within(eventGroup).getByTestId("fe7-app-enable-events")).toBeInTheDocument();
    expect(within(eventGroup).getByTestId("fe7-matrix-key-event:admin")).toBeInTheDocument();
    // cross-cutting/system capabilities land in the 共通 group, not a per-app one
    const common = screen.getByTestId("fe7-app-group-common");
    expect(within(common).getByTestId("fe7-matrix-key-github:read")).toBeInTheDocument();
    expect(within(common).getByTestId("fe7-matrix-key-infra:deploy")).toBeInTheDocument();
    expect(within(common).getByTestId("fe7-matrix-key-audit:read")).toBeInTheDocument();
  });
});

describe("PermissionMatrix — per-app enable + nested level (behavior preserved)", () => {
  it("renders an enable toggle for every app individually (incl gantt/participation)", () => {
    setup();
    for (const id of ["events", "tasks", "gantt", "notifications", "chat", "mail", "usage", "members", "participation", "driveshare", "admin"]) {
      expect(screen.getByTestId(`fe7-app-enable-${id}`)).toBeInTheDocument();
    }
  });

  it("hides the nested level selector until the app is enabled (OFF = collapsed)", () => {
    setup([]);
    expect(screen.queryByTestId("fe7-app-level-gantt")).toBeNull();
  });

  it("enabling an app emits its view key (閲覧まで default)", () => {
    const { onChange } = setup([]);
    fireEvent.click(screen.getByTestId("fe7-app-enable-gantt"));
    expect(onChange).toHaveBeenCalledWith(["app:gantt:view"]);
  });

  it("shows the nested 閲覧/編集作成 selector when enabled", () => {
    setup(["app:gantt:view"]);
    expect(screen.getByTestId("fe7-app-level-gantt")).toBeInTheDocument();
    expect(screen.getByTestId("fe7-app-level-gantt-view")).toBeInTheDocument();
    expect(screen.getByTestId("fe7-app-level-gantt-edit")).toBeInTheDocument();
  });

  it("choosing 編集・作成まで emits view+edit", () => {
    const { onChange } = setup(["app:gantt:view"]);
    fireEvent.click(screen.getByTestId("fe7-app-level-gantt-edit"));
    expect(onChange).toHaveBeenCalledWith(["app:gantt:edit", "app:gantt:view"].sort());
  });

  it("disabling an app clears both keys (independent of other apps)", () => {
    const { onChange } = setup(["app:gantt:edit", "app:gantt:view", "app:mail:view"]);
    fireEvent.click(screen.getByTestId("fe7-app-enable-gantt"));
    expect(onChange).toHaveBeenCalledWith(["app:mail:view"]);
  });

  it("locked app (管理) keeps its enable toggle disabled ON (self-lockout guard)", () => {
    setup(["app:admin:view", "app:admin:edit"], { locked: ["app:admin:view", "app:admin:edit"] });
    const sw = screen.getByTestId("fe7-app-enable-admin") as HTMLInputElement;
    expect(sw).toBeChecked();
    expect(sw).toBeDisabled();
  });
});
