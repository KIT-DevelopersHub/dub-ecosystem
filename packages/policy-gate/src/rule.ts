// The rule vocabulary a policy table is written in. Deliberately tiny: a route is either
// PUBLIC, or it names the catalog permission keys the caller must hold. There is no third
// form, no callback, no "resolve at runtime" escape hatch — anything that needs request
// DATA to decide is NOT an entry-layer concern (see gate.ts's header for where it goes).
import { identity, policy, appRegistry } from "@dub/types";

type PermissionKey = identity.PermissionKey;

/** A route anyone may call, authenticated or not (health probes, public webhooks). */
export const PUBLIC = "public" as const;

/** Non-empty by type: "I thought about this route and it needs no key" must be PUBLIC,
 *  written out, rather than an easy-to-miss empty array. */
export type RequiredKeys = readonly [PermissionKey, ...PermissionKey[]];

/**
 * What one route demands. `RequiredKeys` is conjunctive (the caller must hold EVERY key) —
 * the stricter reading, so a half-finished entry errs toward 403 rather than toward an
 * accidental allow. OR-semantics is intentionally absent: express it as two routes or a
 * single key, never as a looser rule.
 */
export type RouteRule = typeof PUBLIC | RequiredKeys;

/**
 * Which keys a rule demands that `granted` does not hold — `[]` means allowed. The gate and
 * the role x endpoint matrix test both call this, so a snapshot of "who may do what" is
 * produced by the same comparison that runs in production, never a test-only re-reading.
 */
export function missingKeys(rule: RouteRule, granted: Iterable<PermissionKey>): PermissionKey[] {
  if (rule === PUBLIC) return [];
  const held = granted instanceof Set ? granted : new Set(granted);
  return rule.filter((k) => !held.has(k));
}

/** True when `granted` satisfies `rule`. */
export function allows(rule: RouteRule, granted: Iterable<PermissionKey>): boolean {
  return missingKeys(rule, granted).length === 0;
}

/**
 * The keys the ロール管理 3-tier demands for `app` at `level`, plus any fine-grained keys.
 *
 * Use this instead of hand-writing `app:<id>:view` in a table: the app -> key mapping lives
 * in APP_MANIFEST (`@dub/types` appRegistry) and is reached through `policy.keysForAppLevel`,
 * so a table can never disagree with ロール管理 about what 閲覧/編集 means. Throws on an
 * unregistered app id — a typo fails at module load, not on a request.
 */
export function appLevel(
  app: string,
  level: Exclude<policy.AppAccessLevel, "none">,
  ...alsoRequires: PermissionKey[]
): RequiredKeys {
  if (!appRegistry.getApp(app)) {
    throw new Error(`policy-gate: unknown app id "${app}" (not in APP_MANIFEST)`);
  }
  const keys = [...policy.keysForAppLevel(app, level), ...alsoRequires];
  const unique = [...new Set(keys)];
  // keysForAppLevel returns >=1 key for every registered app at view/edit, so the cast is
  // sound; assert anyway so a future manifest change cannot silently produce an empty rule.
  const [first, ...rest] = unique;
  if (first === undefined) throw new Error(`policy-gate: app "${app}" resolved to no keys`);
  return [first, ...rest];
}
