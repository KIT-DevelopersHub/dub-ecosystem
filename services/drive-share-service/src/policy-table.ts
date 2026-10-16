// THE authorization surface of drive-share-service. Every endpoint this Worker serves is
// listed here with the permission keys its caller must hold; `policyGate` (mounted first in
// app.ts) enforces it and nothing else in this service checks permissions. A route added to
// app.ts without a line here is denied at runtime and turns test/policy-table.test.ts red.
//
// Each rule pairs the ロール管理 3-tier (`app:driveshare:view` / `:edit`, via appLevel) with the
// fine-grained Drive key. Both halves matter: the tier is what an admin actually sets per role
// in ロール管理 — before this table it was unenforced here, so a role set to 無効 or 閲覧 could
// still write through the API as long as it carried the legacy `drive:write` key.
import { definePolicyTable, appLevel, PUBLIC } from "@dub/policy-gate";

export const POLICY_TABLE = definePolicyTable({
  // Unauthenticated liveness — app-health-monitor probes this over the Service Binding.
  "GET /internal/health": PUBLIC,

  // ---- reads: 閲覧 on Drive共有 + drive:read ----
  "GET /driveshare/files": appLevel("driveshare", "view", "drive:read"),
  "GET /driveshare/files/:id/permissions": appLevel("driveshare", "view", "drive:read"),
  "GET /driveshare/role-grants": appLevel("driveshare", "view", "drive:read"),
  "GET /driveshare/files/:id/role-grants": appLevel("driveshare", "view", "drive:read"),

  // ---- writes: 編集 on Drive共有 + drive:write ----
  "POST /driveshare/files/:id/permissions": appLevel("driveshare", "edit", "drive:write"),
  "PATCH /driveshare/files/:id/permissions/:permId": appLevel("driveshare", "edit", "drive:write"),
  "DELETE /driveshare/files/:id/permissions/:permId": appLevel("driveshare", "edit", "drive:write"),
  "POST /driveshare/files/:id/role-grants": appLevel("driveshare", "edit", "drive:write"),
  "DELETE /driveshare/files/:id/role-grants/:roleId": appLevel("driveshare", "edit", "drive:write"),
  "POST /driveshare/files/:id/role-grants/:roleId/reapply": appLevel("driveshare", "edit", "drive:write"),
  "PUT /driveshare/files/:id/link": appLevel("driveshare", "edit", "drive:write"),
});
