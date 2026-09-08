// Real-browser proof that the role permission matrix is grouped BY LAUNCHER APP (MECE):
//   - opening a role shows one fieldset per app (メール / イベント / タスク・ガント / 名簿・ロール
//     管理 …) plus a single 共通・システム連携 group, NOT a separate floating "アプリのアクセス権"
//     block alongside flat domain sections,
//   - each app group nests BOTH its access toggle (app-access) AND its capability keys.
// Screenshot is written next to the spec.
import { test, expect } from "@playwright/test";

test("role matrix is grouped by app with a single 共通 group", async ({ page }) => {
  await page.goto("/");

  // Navigate to ロール管理 (sidebar shield nav) and open the built-in admin role.
  await page.getByTestId("fe7-nav-shield").click();
  await expect(page.getByTestId("fe7-roles-list")).toBeVisible();
  await page.getByTestId("fe7-roles-open-role_admin").click();
  const matrix = page.getByTestId("fe7-role-role_admin-permission-matrix");
  await expect(matrix).toBeVisible();

  // Per-app groups render, each holding its access row + capabilities.
  await expect(page.getByTestId("fe7-role-role_admin-app-group-mail")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-app-group-event")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-app-group-task")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-app-group-identity")).toBeVisible();
  await expect(page.getByTestId("fe7-role-role_admin-app-group-common")).toBeVisible();

  // Group headings read as launcher apps + one system bucket.
  await expect(matrix.getByText("メール", { exact: true })).toBeVisible();
  await expect(matrix.getByText("タスク・ガント", { exact: true })).toBeVisible();
  await expect(matrix.getByText("共通・システム連携", { exact: true })).toBeVisible();

  // The app access row and a capability key live in the SAME app group (folded together).
  const eventGroup = page.getByTestId("fe7-role-role_admin-app-group-event");
  await expect(eventGroup.getByTestId("fe7-role-role_admin-app-enable-events")).toBeVisible();
  await expect(eventGroup.getByTestId("fe7-role-role_admin-matrix-key-event:admin")).toBeVisible();

  // The old standalone "アプリのアクセス権" block is gone (folded into the groups).
  await expect(page.getByTestId("fe7-role-role_admin-app-access-section")).toHaveCount(0);

  await page.screenshot({ path: "e2e/.output/rbac-app-grouping.png", fullPage: true });
});
