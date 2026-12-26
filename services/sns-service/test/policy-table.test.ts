// The policy layer's self-enforcement for sns-service: the router and POLICY_TABLE must match both
// ways, and the role matrix freezes view / edit / edit + sns:post (only the last may send).
import { describe, it, expect } from "vitest";
import { allows, assertRouteCoverage, checkRouteCoverage, type RouteRule } from "@dub/policy-gate";
import type { identity } from "@dub/types";
import { POLICY_TABLE } from "../src/policy-table";
import { makeApp } from "./harness";

function allowedRoutes(keys: identity.PermissionKey[]): string[] {
  return Object.entries(POLICY_TABLE)
    .filter(([, rule]) => allows(rule as RouteRule, keys))
    .map(([route]) => route)
    .sort();
}

const VIEW = ["GET /sns/instagram/status", "GET /sns/instagram/stories", "GET /sns/instagram/stories/:id"];
const SEND = ["POST /sns/instagram/stories"];

describe("route coverage (POLICY_TABLE <-> router)", () => {
  it("every registered endpoint has exactly one rule, and no rule is orphaned", async () => {
    const { app } = await makeApp();
    expect(checkRouteCoverage(app, POLICY_TABLE)).toEqual({ ok: true, unlisted: [], orphaned: [] });
    expect(() => assertRouteCoverage(app, POLICY_TABLE)).not.toThrow();
  });
});

describe("role x endpoint matrix (frozen)", () => {
  it("view / edit / edit + sns:post — only the last may send", () => {
    expect(allowedRoutes([])).toEqual([]);
    expect(allowedRoutes(["app:sns:view"])).toEqual([...VIEW].sort());
    expect(allowedRoutes(["app:sns:view", "app:sns:edit"])).toEqual([...VIEW].sort()); // edit だけでは送れない
    expect(allowedRoutes(["app:sns:view", "app:sns:edit", "sns:post"])).toEqual([...SEND, ...VIEW].sort());
    expect(allowedRoutes(["sns:post"])).toEqual([]); // 鍵だけでアプリの権限が無ければ何も通らない
  });

  it("every internal route is INTERNAL (no key opens them)", () => {
    const internal = Object.entries(POLICY_TABLE).filter(([route]) => route.includes("/internal/"));
    expect(internal.length).toBe(2);
    for (const [, rule] of internal) expect(rule).toBe("internal");
  });
});
