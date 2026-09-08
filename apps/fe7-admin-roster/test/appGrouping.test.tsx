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

describe("PermissionMatrix — table form (rows = apps, columns = operations)", () => {
  it("renders one row per launcher app-group + a trailing 共通 row", () => {
    setup();
    for (const id of ["event", "task", "notif", "chat", "mail", "usage", "identity", "drive"]) {
      expect(screen.getByTestId(`fe7-matrix-row-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("fe7-matrix-row-common")).toBeInTheDocument();
  });

  it("renders the three operation columns as headers (閲覧 / 編集・作成 / 管理)", () => {
    setup();
    expect(screen.getByTestId("fe7-matrix-col-view")).toHaveTextContent("閲覧");
    expect(screen.getByTestId("fe7-matrix-col-edit")).toHaveTextContent("編集・作成");
    expect(screen.getByTestId("fe7-matrix-col-manage")).toHaveTextContent("管理");
  });

  it("places each key in the correct app×operation cell (event row)", () => {
    setup();
    const viewCell = screen.getByTestId("fe7-matrix-cell-event-view");
    const editCell = screen.getByTestId("fe7-matrix-cell-event-edit");
    const manageCell = screen.getByTestId("fe7-matrix-cell-event-manage");
    // app-access view key + event:read live in 閲覧
    expect(within(viewCell).getByTestId("fe7-matrix-key-app:events:view")).toBeInTheDocument();
    expect(within(viewCell).getByTestId("fe7-matrix-key-event:read")).toBeInTheDocument();
    // app-access edit key + event:write live in 編集・作成
    expect(within(editCell).getByTestId("fe7-matrix-key-app:events:edit")).toBeInTheDocument();
    expect(within(editCell).getByTestId("fe7-matrix-key-event:write")).toBeInTheDocument();
    // event:admin lives in 管理
    expect(within(manageCell).getByTestId("fe7-matrix-key-event:admin")).toBeInTheDocument();
  });

  it("folds multi-app domains into one row (tasks + gantt under タスク・ガント)", () => {
    setup();
    const viewCell = screen.getByTestId("fe7-matrix-cell-task-view");
    expect(within(viewCell).getByTestId("fe7-matrix-key-app:tasks:view")).toBeInTheDocument();
    expect(within(viewCell).getByTestId("fe7-matrix-key-app:gantt:view")).toBeInTheDocument();
    // members + participation + admin all live in the identity row
    const idView = screen.getByTestId("fe7-matrix-cell-identity-view");
    expect(within(idView).getByTestId("fe7-matrix-key-app:members:view")).toBeInTheDocument();
    expect(within(idView).getByTestId("fe7-matrix-key-app:participation:view")).toBeInTheDocument();
    expect(within(idView).getByTestId("fe7-matrix-key-app:admin:view")).toBeInTheDocument();
  });

  it("renders a disabled 該当なし cell where an app has no key for that operation (usage 管理)", () => {
    setup();
    expect(screen.getByTestId("fe7-matrix-na-usage-manage")).toBeInTheDocument();
    expect(screen.queryByTestId("fe7-matrix-cell-usage-manage")).toBeNull();
    // drive has no 管理 key either
    expect(screen.getByTestId("fe7-matrix-na-drive-manage")).toBeInTheDocument();
  });

  it("collects cross-cutting/system keys in the 共通 row", () => {
    setup();
    const common = screen.getByTestId("fe7-matrix-row-common");
    expect(within(common).getByTestId("fe7-matrix-key-github:read")).toBeInTheDocument();
    expect(within(common).getByTestId("fe7-matrix-key-infra:deploy")).toBeInTheDocument();
    expect(within(common).getByTestId("fe7-matrix-key-audit:read")).toBeInTheDocument();
  });
});

describe("PermissionMatrix — cell toggles (app-access edit⇒view preserved)", () => {
  it("toggling an app 閲覧 cell on emits its view key", () => {
    const { onChange } = setup([]);
    fireEvent.click(screen.getByTestId("fe7-matrix-key-app:gantt:view"));
    expect(onChange).toHaveBeenCalledWith(["app:gantt:view"]);
  });

  it("toggling an app 編集 cell on co-adds its view key (edit⇒view)", () => {
    const { onChange } = setup([]);
    fireEvent.click(screen.getByTestId("fe7-matrix-key-app:gantt:edit"));
    expect(onChange).toHaveBeenCalledWith(["app:gantt:edit", "app:gantt:view"].sort());
  });

  it("toggling an app 閲覧 cell off clears its edit key too (view off ⇒ edit off)", () => {
    const { onChange } = setup(["app:gantt:edit", "app:gantt:view", "app:mail:view"]);
    fireEvent.click(screen.getByTestId("fe7-matrix-key-app:gantt:view"));
    expect(onChange).toHaveBeenCalledWith(["app:mail:view"]);
  });

  it("toggling a capability key is independent (event:write)", () => {
    const { onChange } = setup(["event:read"]);
    fireEvent.click(screen.getByTestId("fe7-matrix-key-event:write"));
    expect(onChange).toHaveBeenCalledWith(["event:read", "event:write"].sort());
  });

  it("locked key stays checked + disabled (self-lockout guard)", () => {
    setup(["identity:admin"], { locked: ["identity:admin"] });
    const sw = screen.getByTestId("fe7-matrix-key-identity:admin") as HTMLInputElement;
    expect(sw).toBeChecked();
    expect(sw).toBeDisabled();
  });
});
