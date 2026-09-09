// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RoleListPage } from "../src/components/RoleListPage";
import { renderWithProviders, makeMe } from "./renderWithProviders";

// The role screen is ONE role×permission matrix: COLUMNS = roles, ROWS = permissions
// (app-grouped), each CELL = whether that role holds that permission (a toggle).
describe("RoleListPage (role × permission matrix)", () => {
  it("shows a skeleton while loading (not the empty state), then the matrix (FRONTEND_GUIDE §5)", async () => {
    renderWithProviders(<RoleListPage />);
    expect(screen.getByTestId("fe7-roles-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("fe7-roles-empty")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());
    expect(screen.queryByTestId("fe7-roles-skeleton")).not.toBeInTheDocument();
  });

  it("renders one COLUMN per role (admin / member / organizer + custom roles) with a system/custom badge", async () => {
    renderWithProviders(<RoleListPage />);
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());

    // every role gets its own column header showing the role name
    expect(screen.getByTestId("fe7-role-matrix-col-role_admin")).toHaveTextContent("admin");
    expect(screen.getByTestId("fe7-role-matrix-col-role_member")).toHaveTextContent("member");
    expect(screen.getByTestId("fe7-role-matrix-col-role_organizer")).toHaveTextContent("organizer");
    expect(screen.getByTestId("fe7-role-matrix-col-role_reviewer")).toHaveTextContent("reviewer");

    // system roles are marked システム, custom roles カスタム
    expect(screen.getByTestId("fe7-role-matrix-system-role_admin")).toBeInTheDocument();
    expect(screen.getByTestId("fe7-role-matrix-custom-role_organizer")).toBeInTheDocument();
  });

  it("renders ROWS = permission items grouped by app, with a cell toggle per role", async () => {
    renderWithProviders(<RoleListPage />);
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());

    // app group headings (rows), reusing task-46/60 grouping
    expect(screen.getByTestId("fe7-role-matrix-group-event")).toBeInTheDocument();
    expect(screen.getByTestId("fe7-role-matrix-group-common")).toBeInTheDocument();

    // one permission row with a cell per role for event:read
    expect(screen.getByTestId("fe7-role-matrix-permrow-event:read")).toBeInTheDocument();
    expect(screen.getByTestId("fe7-role-matrix-cell-role_admin-event:read")).toBeInTheDocument();
    expect(screen.getByTestId("fe7-role-matrix-cell-role_member-event:read")).toBeInTheDocument();
  });

  it("cell state reflects whether each role holds the permission", async () => {
    renderWithProviders(<RoleListPage />);
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());

    // organizer has event:write; member does not
    const orgWrite = screen.getByTestId("fe7-role-matrix-toggle-role_organizer-event:write") as HTMLInputElement;
    const memberWrite = screen.getByTestId("fe7-role-matrix-toggle-role_member-event:write") as HTMLInputElement;
    expect(orgWrite.checked).toBe(true);
    expect(memberWrite.checked).toBe(false);
  });

  it("toggling a cell grants the permission to that role (optimistic) and persists", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RoleListPage />);
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());

    const cell = screen.getByTestId("fe7-role-matrix-toggle-role_organizer-task:read") as HTMLInputElement;
    expect(cell.checked).toBe(false);
    // organizer starts with 2 permissions
    expect(screen.getByTestId("fe7-role-matrix-col-role_organizer")).toHaveTextContent("2 権限");

    await user.click(cell);

    // optimistic: instantly on, and the column count rises to 3 after persist/refetch
    expect((screen.getByTestId("fe7-role-matrix-toggle-role_organizer-task:read") as HTMLInputElement).checked).toBe(true);
    await waitFor(() =>
      expect(screen.getByTestId("fe7-role-matrix-col-role_organizer")).toHaveTextContent("3 権限"),
    );
  });

  it("admin's system-fixed keys (identity:admin) render locked (🔒) and cannot be toggled off", async () => {
    renderWithProviders(<RoleListPage />);
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());

    const adminGate = screen.getByTestId("fe7-role-matrix-toggle-role_admin-identity:admin") as HTMLInputElement;
    expect(adminGate.checked).toBe(true);
    expect(adminGate.disabled).toBe(true);
    expect(screen.getByTestId("fe7-role-matrix-lock-role_admin-identity:admin")).toHaveTextContent("固定");

    // the same key on a non-admin role is a normal editable toggle
    expect((screen.getByTestId("fe7-role-matrix-toggle-role_member-identity:admin") as HTMLInputElement).disabled).toBe(false);
  });

  it("admin can delete a custom role from its column; deleting is confirmed", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RoleListPage />);
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());

    // system roles have no delete affordance; custom roles do
    expect(screen.queryByTestId("fe7-role-matrix-delete-role_admin")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("fe7-role-matrix-delete-role_organizer"));
    const confirm = await screen.findByTestId("fe7-roles-delete-confirm");
    await user.click(within(confirm).getByRole("button", { name: "削除する" }));

    await waitFor(() => expect(screen.queryByTestId("fe7-role-matrix-col-role_organizer")).not.toBeInTheDocument());
  });

  it("read-only user sees the matrix but every toggle is disabled and there is no create/delete", async () => {
    renderWithProviders(<RoleListPage />, { me: makeMe(["identity:read"]) });
    await waitFor(() => expect(screen.getByTestId("fe7-role-matrix")).toBeInTheDocument());

    expect(screen.queryByTestId("fe7-roles-new")).not.toBeInTheDocument();
    expect(screen.queryByTestId("fe7-role-matrix-delete-role_organizer")).not.toBeInTheDocument();
    expect((screen.getByTestId("fe7-role-matrix-toggle-role_organizer-event:read") as HTMLInputElement).disabled).toBe(true);
  });
});
