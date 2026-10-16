// The two tests that make the policy layer self-enforcing for lp-analytics:
//  1. ROUTE COVERAGE — router endpoints and POLICY_TABLE keys match exactly, both directions.
//  2. ROLE x ENDPOINT MATRIX — what each LP管理 role can reach, frozen. Loosening a rule shows
//     up as an added route in this file's diff.
import { describe, it, expect } from "vitest";
import { allows, assertRouteCoverage, checkRouteCoverage, protectableRouteKeys, type RouteRule } from "@dub/policy-gate";
import type { identity } from "@dub/types";
import { POLICY_TABLE } from "../src/policy-table";
import { get, makeApp } from "./harness";

function allowedRoutes(keys: identity.PermissionKey[]): string[] {
  return Object.entries(POLICY_TABLE)
    .filter(([, rule]) => allows(rule as RouteRule, keys))
    .map(([route]) => route)
    .sort();
}

const routes = (prefix: string[]) => Object.keys(POLICY_TABLE).filter((r) => prefix.some((p) => r === p)).sort();

const INTERNAL_ROUTES = Object.keys(POLICY_TABLE)
  .filter((r) => r === "GET /health" || r.includes(" /lp/internal/"))
  .sort();
const VIEW_ROUTES = routes([
  "GET /lp/stats",
  "GET /lp/site-traffic",
  "GET /lp/visits",
  "GET /lp/links",
  "GET /lp/publish",
  "GET /lp/tickets",
  "GET /lp/tickets/payment-mode",
  "GET /lp/proposals",
]);
const EDIT_ROUTES = routes([
  "POST /lp/links",
  "PATCH /lp/links/:id",
  "POST /lp/tickets/fields",
  "POST /lp/tickets/types",
  "PATCH /lp/tickets/types/:id",
  "GET /lp/tickets/orders",
  "POST /lp/proposals/fields",
  "GET /lp/proposals/submissions",
  "PATCH /lp/proposals/submissions/:id",
]);
const PUBLISH_ROUTES = Object.keys(POLICY_TABLE)
  .filter((r) => !INTERNAL_ROUTES.includes(r) && !VIEW_ROUTES.includes(r) && !EDIT_ROUTES.includes(r))
  .sort();

// identity/0009 + 0010: admin holds app:lp:view + edit; 0016: lp:publish is admin only.
const ROLE_KEYS: Record<string, identity.PermissionKey[]> = {
  admin: ["app:lp:view", "app:lp:edit", "lp:publish"],
  editor: ["app:lp:view", "app:lp:edit"],
  viewer: ["app:lp:view"],
  // lp:publish on a 閲覧-only tier: the tier caps it (no publish-level route opens).
  "publish-on-view-tier": ["app:lp:view", "lp:publish"],
  none: [],
};

describe("route coverage (POLICY_TABLE <-> router)", () => {
  it("every registered endpoint has exactly one rule, and no rule is orphaned", async () => {
    const { app } = await makeApp("memory");
    expect(checkRouteCoverage(app, POLICY_TABLE)).toEqual({ ok: true, unlisted: [], orphaned: [] });
    expect(() => assertRouteCoverage(app, POLICY_TABLE)).not.toThrow();
    expect(protectableRouteKeys(app).sort()).toEqual(Object.keys(POLICY_TABLE).sort());
  });

  it("a route added without a table line is caught by coverage AND denied at runtime", async () => {
    const { app } = await makeApp("memory", "edit", 5000, null, ["lp:publish"]);
    app.get("/lp/tickets/secret", (c) => c.json({ leaked: true }));
    expect(checkRouteCoverage(app, POLICY_TABLE).unlisted).toEqual(["GET /lp/tickets/secret"]);
    expect((await app.fetch(get("/lp/tickets/secret"))).status).toBe(403);
  });
});

describe("role x endpoint matrix (frozen)", () => {
  it("matches the committed matrix", () => {
    const actual = Object.fromEntries(Object.entries(ROLE_KEYS).map(([role, keys]) => [role, allowedRoutes(keys)]));
    expect(actual).toEqual({
      admin: [...VIEW_ROUTES, ...EDIT_ROUTES, ...PUBLISH_ROUTES].sort(),
      editor: [...VIEW_ROUTES, ...EDIT_ROUTES].sort(),
      viewer: VIEW_ROUTES,
      "publish-on-view-tier": VIEW_ROUTES,
      none: [],
    });
  });

  it("the payment-mode switch is publish-level (system admin only)", () => {
    for (const r of ["POST /lp/tickets/payment-mode", "POST /lp/tickets/payment-mode/preflight"]) {
      if (r in POLICY_TABLE) expect(PUBLISH_ROUTES).toContain(r);
    }
  });

  it("no role reaches an internal route from outside", () => {
    const every = [...new Set(Object.values(ROLE_KEYS).flat())];
    for (const r of INTERNAL_ROUTES) expect(allowedRoutes(every)).not.toContain(r);
  });
});
