// Real-browser proof that the role permissions render as ONE MATRIX TABLE:
//   - rows = launcher apps (メール / イベント / タスク・ガント / 名簿・ロール管理 …) plus a
//     single 共通・システム連携 row,
//   - columns = operation levels (閲覧 / 編集・作成 / 管理),
//   - each cell holds that app×operation's toggle(s); apps with no key for an operation
//     show a disabled 該当なし cell.
// Screenshot is written next to the spec.
import { test, expect } from "@playwright/test";

test("role permissions render as an app × operation matrix", async ({ page }) => {
  await page.goto("/");

  // Navigate to ロール管理 (sidebar shield nav) and open the built-in admin role.
  await page.getByTestId("fe7-nav-shield").click();
  await expect(page.getByTestId("fe7-roles-list")).toBeVisible();
  await page.getByTestId("fe7-roles-open-role_admin").click();
  const matrix = page.getByTestId("fe7-role-role_admin-permission-matrix");
  await expect(matrix).toBeVisible();

  // Operation columns (横軸).
  await expect(page.getByTestId("fe7-role-role_admin-matrix-col-view")).toContainText("閲覧");
  await expect(page.getByTestId("fe7-role-role_admin-matrix-col-edit")).toContainText("編集・作成");
  await expect(page.getByTestId("fe7-role-role_admin-matrix-col-manage")).toContainText("管理");

  // App rows (縦軸) — one per launcher app + a single 共通 row.
  await expect(page.getByTestId("fe7-role-role_admin-matrix-row-mail")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-matrix-row-event")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-matrix-row-task")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-matrix-row-identity")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-matrix-row-common")).toBeVisible();

  // Row/column headings read as launcher apps + operations.
  await expect(matrix.getByText("メール", { exact: true })).toBeVisible();
  await expect(matrix.getByText("タスク・ガント", { exact: true })).toBeVisible();
  await expect(matrix.getByText("共通・システム連携", { exact: true })).toBeVisible();

  // A cell holds the app×operation toggle; event:admin sits in the イベント 管理 cell.
  const eventManage = page.getByTestId("fe7-role-role_admin-matrix-cell-event-manage");
  await expect(eventManage.getByTestId("fe7-role-role_admin-matrix-key-event:admin")).toBeVisible();

  // An app with no key for an operation shows a disabled 該当なし cell (usage 管理).
  await expect(page.getByTestId("fe7-role-role_admin-matrix-na-usage-manage")).toBeVisible();

  await page.screenshot({ path: "e2e/.output/rbac-app-grouping.png", fullPage: true });
});
