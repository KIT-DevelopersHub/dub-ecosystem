// Real-browser proof that the role management screen is ONE role×permission MATRIX:
//   - COLUMNS = each role (admin / member / organizer + custom roles),
//   - ROWS = permission items grouped by launcher app (task-46/60 grouping reused),
//   - each CELL = whether that role holds that permission, as an on/off toggle.
// Also proves a cell can be flipped and that admin's system-fixed key is locked (🔒).
// Screenshot is written next to the spec.
import { test, expect } from "@playwright/test";

test("role permissions render as a role × permission matrix and cells toggle", async ({ page }) => {
  await page.goto("/");

  // Navigate to ロール管理 (sidebar shield nav).
  await page.getByTestId("fe7-nav-shield").click();
  const matrix = page.getByTestId("fe7-role-matrix");
  await expect(matrix).toBeVisible();

  // COLUMNS = roles (横軸). Every role gets its own column header.
  await expect(page.getByTestId("fe7-role-matrix-col-role_admin")).toContainText("admin");
  await expect(page.getByTestId("fe7-role-matrix-col-role_member")).toContainText("member");
  await expect(page.getByTestId("fe7-role-matrix-col-role_organizer")).toContainText("organizer");
  await expect(page.getByTestId("fe7-role-matrix-col-role_reviewer")).toContainText("reviewer");

  // ROWS = permissions grouped by app (縦軸).
  await expect(page.getByTestId("fe7-role-matrix-group-event")).toBeVisible();
  await expect(page.getByTestId("fe7-role-matrix-group-common")).toBeVisible();
  await expect(page.getByTestId("fe7-role-matrix-permrow-event:read")).toBeVisible();

  // A cell = one role×permission toggle. organizer holds event:write; member does not.
  const orgWrite = page.getByTestId("fe7-role-matrix-toggle-role_organizer-event:write");
  const memberWrite = page.getByTestId("fe7-role-matrix-toggle-role_member-event:write");
  await expect(orgWrite).toBeChecked();
  await expect(memberWrite).not.toBeChecked();

  // Flip a cell: grant task:read to organizer (optimistic) and see it turn on. The Switch
  // input is visually hidden behind its track, so click the associated label (as a user does).
  const orgTask = page.getByTestId("fe7-role-matrix-toggle-role_organizer-task:read");
  await expect(orgTask).not.toBeChecked();
  await page.locator('label[for="fe7-sw-role_organizer-task:read"]').click();
  await expect(orgTask).toBeChecked();

  // admin's system-fixed identity:admin cell is locked (checked + disabled + 🔒).
  const adminGate = page.getByTestId("fe7-role-matrix-toggle-role_admin-identity:admin");
  await expect(adminGate).toBeChecked();
  await expect(adminGate).toBeDisabled();
  await expect(page.getByTestId("fe7-role-matrix-lock-role_admin-identity:admin")).toBeVisible();

  await page.screenshot({ path: "e2e/.output/rbac-role-matrix.png", fullPage: true });
});
