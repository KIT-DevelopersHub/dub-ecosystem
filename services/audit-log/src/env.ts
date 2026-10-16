import type { D1Database, R2Bucket, Fetcher } from "@cloudflare/workers-types";
import type { RequestContext } from "@dub/http";
import type { PolicyGateVars } from "@dub/policy-gate";

// Worker bindings (wrangler.toml). Deploy is out of scope for this unit.
export interface Env {
  DB: D1Database; // shared dub-core D1 (audit_ namespace only)
  // R2 bucket for the monthly NDJSON archive. Optional: absent on the Workers FREE plan
  // (wrangler.free.toml binds no R2), in which case the scheduled handler skips archiving.
  AUDIT_ARCHIVE?: R2Bucket;
  SVC_IDENTITY: Fetcher; // identity-roster Service Binding (/authz/check, via the policy gate)
}

// Hono per-request variables. `userId` comes from PolicyGateVars: the gate publishes it on every
// key-gated route (the two /audit reads), and on an INTERNAL route only when the calling service
// propagated one. The old `authClient` / `authn` vars are gone — @dub/policy-gate replaced
// @dub/auth-client as this service's one authorization layer (see src/policy-table.ts).
export interface Vars extends PolicyGateVars {
  dubCtx: RequestContext;
}

export type AppBindings = { Bindings: Env; Variables: Vars };
