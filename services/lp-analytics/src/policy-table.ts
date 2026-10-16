// THE authorization surface of lp-analytics. Every endpoint is listed here; `policyGate`
// (mounted first in app.ts) enforces it and nothing else in this service checks permissions.
// A route added to app.ts without a line here is denied at runtime and turns
// test/policy-table.test.ts red.
//
// LP管理 tiers (ロール管理): view = read the numbers, edit = manage links / types / fields and
// read buyers' personal data, edit + lp:publish (dangerous, system admin only per identity/0016)
// = anything that changes what the public site does or that is worth money: the live version,
// ticket sales on/off, coupons, approving a paid order, and the Stripe payment mode.
import { definePolicyTable, appLevel, INTERNAL } from "@dub/policy-gate";

const VIEW = appLevel("lp", "view");
const EDIT = appLevel("lp", "edit");
const PUBLISH = appLevel("lp", "edit", "lp:publish");

export const POLICY_TABLE = definePolicyTable({
  // Liveness. No external prober exists; INTERNAL keeps it off the open internet by decision.
  "GET /health": INTERNAL,

  // ---- s2s only: the gateway's public beacon + the public LP Worker (service binding) ----
  "POST /lp/internal/visits": INTERNAL,
  "GET /lp/internal/publish": INTERNAL,
  "GET /lp/internal/tickets": INTERNAL,
  "POST /lp/internal/tickets/checkout": INTERNAL,
  "POST /lp/internal/tickets/coupon": INTERNAL,
  "POST /lp/internal/tickets/confirm": INTERNAL,
  "POST /lp/internal/tickets/stripe-webhook": INTERNAL,
  "GET /lp/internal/proposals": INTERNAL,
  "POST /lp/internal/proposals/submit": INTERNAL,

  // ---- 流入URL / 訪問ログ ----
  "GET /lp/stats": VIEW,
  "GET /lp/site-traffic": VIEW,
  "GET /lp/visits": VIEW,
  "GET /lp/links": VIEW,
  "POST /lp/links": EDIT,
  "PATCH /lp/links/:id": EDIT,

  // ---- 公開版切り替え ----
  "GET /lp/publish": VIEW,
  "POST /lp/publish": PUBLISH,

  // ---- チケット ----
  "GET /lp/tickets": VIEW,
  "POST /lp/tickets/enabled": PUBLISH,
  "POST /lp/tickets/cta": PUBLISH,
  "POST /lp/tickets/fields": EDIT,
  "POST /lp/tickets/types": EDIT,
  "PATCH /lp/tickets/types/:id": EDIT,
  "GET /lp/tickets/orders": EDIT,
  "POST /lp/tickets/orders/:id/approve": PUBLISH,
  "GET /lp/tickets/coupons": PUBLISH,
  "POST /lp/tickets/coupons": PUBLISH,
  "PATCH /lp/tickets/coupons/:id": PUBLISH,

  // ---- 登壇者募集 ----
  "GET /lp/proposals": VIEW,
  "POST /lp/proposals/enabled": PUBLISH,
  "POST /lp/proposals/fields": EDIT,
  "GET /lp/proposals/submissions": EDIT,
  "PATCH /lp/proposals/submissions/:id": EDIT,
});
