// @dub/policy-gate — the declarative entry-layer PEP. A service declares ONE table of
// `METHOD /path -> PermissionKey[]`, mounts `policyGate` first, and performs no other
// authorization anywhere. Routes absent from the table are denied, and a CI test
// (assertRouteCoverage) fails the build when the two drift.
export { PUBLIC, appLevel, missingKeys, allows, type RouteRule, type RequiredKeys } from "./rule";
export { definePolicyTable, type PolicyTable, type RouteKey, type HttpMethod } from "./table";
export { policyGate, type PolicyGateOptions, type PolicyGateVars, type PermissionGranter } from "./gate";
export { createAuthzGranter, type AuthzGranterOptions } from "./authz";
export { checkRouteCoverage, assertRouteCoverage, type CoverageResult } from "./coverage";
export { routeKey, protectableRouteKeys, matchedRouteKey, type RoutedApp, type RegisteredRoute } from "./routes";
