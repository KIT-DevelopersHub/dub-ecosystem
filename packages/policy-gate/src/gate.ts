// policyGate — THE authorization layer. Mounted once, first, as `app.use("*", ...)`, so it
// runs before any handler on any route, including routes added after it.
//
// WHY it exists (the bug class it closes):
//   Authorization used to be opt-in per route (`requireAuth, requirePerm(KEY)` repeated in
//   every `app.get(...)` call). A route that simply forgot the middleware was WIDE OPEN, and
//   nothing anywhere could notice: there is no artifact listing what should be checked, so
//   "no check" and "intentionally public" looked identical. Every new endpoint was another
//   chance to leave a hole.
//   Here the table is that artifact. A route the table does not mention is DENIED, not
//   allowed, and the coverage test (see coverage.ts) turns the omission red in CI. Forgetting
//   is now a loud failure instead of a silent hole.
//
// THE RULE for services using this: no other layer performs an authorization check. No
// `requirePermission` on a route, no `if (!perms.includes(...))` in a handler or service.
// One table, one decision, one place to read.
//
// NOT this layer's job: anything that needs request DATA to decide — "is this task in a
// project the caller owns?" Entry-layer rules are static (method + route pattern -> keys);
// per-resource ownership is a domain rule and belongs in the service/usecase that already
// loaded the row. The split is deliberate: the gate stays a lookup plus one comparison, and
// therefore stays trivially auditable.
import type { MiddlewareHandler } from "hono";
import { errors } from "@dub/errors";
import { HDR_USER_ID } from "@dub/observability";
import { common, type identity } from "@dub/types";
import { PUBLIC, missingKeys, type RouteRule } from "./rule";
import type { PolicyTable } from "./table";
import { matchedRouteKey } from "./routes";

type PermissionKey = identity.PermissionKey;

/**
 * Port to the authorization decision point: which of `keys` does `userId` hold in `orgId`?
 * One call per request regardless of how many keys a rule names. Implementations MUST fail
 * closed (throw, never return a partial "allow") when identity is unreachable — see
 * `createAuthzGranter`.
 */
export type PermissionGranter = (
  userId: string,
  orgId: string,
  keys: readonly PermissionKey[],
) => Promise<readonly PermissionKey[]>;

/** Hono Variables the gate populates for handlers downstream. */
export type PolicyGateVars = {
  /** Authenticated caller. Set for every non-PUBLIC route, so handlers never re-read the
   *  header or re-check whether authn happened. */
  userId: string;
};

export interface PolicyGateOptions {
  /** Service name, for the deny message / logs. */
  service: string;
  /** The service's complete route -> rule table. */
  table: PolicyTable;
  granted: PermissionGranter;
  /** Org the request acts in. Defaults to the single P0 org. */
  orgId?: string;
}

export function policyGate(opts: PolicyGateOptions): MiddlewareHandler<{ Variables: PolicyGateVars }> {
  const orgId = opts.orgId ?? common.DUB_DEFAULT_ORG_ID;

  return async (c, next) => {
    const key = matchedRouteKey(c);
    // No endpoint matched — nothing exists to authorize; Hono answers 404.
    if (key === null) return next();

    const rule: RouteRule | undefined = opts.table[key as keyof PolicyTable];
    if (rule === undefined) {
      // Fail closed. A new endpoint without a table entry is unreachable rather than open;
      // `coverage.ts` makes this a CI failure so it is never discovered in production.
      throw errors.forbidden(`${opts.service}: no policy rule for ${key}`, {
        reason: "no_policy_rule",
        route: key,
      });
    }
    if (rule === PUBLIC) return next();

    const userId = c.req.header(HDR_USER_ID);
    if (!userId) throw errors.unauthenticated(`${HDR_USER_ID} absent`);
    c.set("userId", userId);

    const held = await opts.granted(userId, orgId, rule);
    const missing = missingKeys(rule, held);

    // ── the one authorization decision in this service ──
    if (missing.length > 0) {
      throw errors.forbidden(`permission denied: ${missing.join(", ")}`, {
        reason: "missing_permission",
        route: key,
        required: [...rule],
        missing,
      });
    }

    await next();
  };
}
