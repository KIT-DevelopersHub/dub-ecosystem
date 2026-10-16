// THE authorization surface of audit-log. Every endpoint this Worker serves is listed here with
// what its caller must carry; `policyGate` (mounted first in app.ts) enforces it and nothing else
// in this service checks anything. A route added to app.ts without a line here is denied at
// runtime and turns test/policy-table.test.ts red.
//
// Shape of this service: three internal routes (liveness + the whole write surface) and two
// externally reachable reads of the audit trail.
//
// NO `appLevel` HERE, and that is not an oversight — APP_MANIFEST has no `audit` app
// (docs/policy-coverage-inventory.md §3(c)), so `appLevel("audit", ...)` would THROW at module
// load (rule.ts's `getApp` check). The bare domain key is the correct expression today. If an
// `audit` app with `app:audit:view/edit` is ever added to the manifest, these two entries become
// `appLevel("audit", "view", "audit:read")` — nothing else changes.
import { definePolicyTable, INTERNAL } from "@dub/policy-gate";

export const POLICY_TABLE = definePolicyTable({
  // ---- internal: liveness + the entire write surface ----
  //
  // All three were previously covered by one hand-rolled `app.use("/internal/*", ...)`
  // middleware that threw 404 when `x-dub-internal` was absent. That guard is now the INTERNAL
  // rule, which is the point of the form: the internal-only routes are VISIBLE in the table
  // instead of being invisible to a reader of it, and a new `/internal/*` route can no longer
  // inherit protection silently (it needs its own line, and coverage fails without one).
  //
  // The status code changes 404 -> 403 (`reason: "internal_only"`). Accepted deliberately:
  //   - no external observer can see the difference. api-gateway's `audit` segment forwards
  //     `/audit/*` only, so `/internal/log` has no gateway path at all, AND the gateway
  //     edge-404s `/api/v1/audit/internal/` via `internalOnlyPaths` before anything is
  //     forwarded. The 404-vs-403 distinction was only ever observable to our own Workers.
  //   - uniformity is worth more than the (unreachable) extra obscurity: every gated service in
  //     the ecosystem answers `403 internal_only` for this cause, so an operator reading a log
  //     line does not have to know which service invented which code.
  //
  // INTERNAL rather than PUBLIC for the probe, per rule.ts ("Do NOT reach for [PUBLIC] for a
  // liveness probe ... that is INTERNAL, which is enforced rather than merely assumed"). Note
  // that audit-log needs this more than most: `wrangler.toml` has NO `workers_dev` line (only
  // `wrangler.free.toml` sets it false), so a deploy from that config would publish this Worker
  // on *.workers.dev — where PUBLIC would be a real hole rather than a theoretical one.
  "GET /internal/health": INTERNAL,

  // Synchronous fail-close write (the 5 SYNC_AUDIT_ACTIONS). Probed/called only over Service
  // Bindings by the services that must not proceed if the record did not land.
  "POST /internal/log": INTERNAL,

  // Async ingest: the landing route the @dub/freeq outbox drain (freeq-drain) POSTs each due
  // row to, over its SVC_AUDIT_LOG binding with the marker attached.
  "POST /internal/audit-async": INTERNAL,

  // ---- external: reading the audit trail ----
  //
  // `audit:read`, held by admin / maintainer / organizer and NOT by member (identity migration
  // 0002). Reached through api-gateway (segment "audit", auth=required), which forwards
  // x-dub-user-id. Exactly the keys the removed `requirePermission("audit:read")` demanded, so
  // the move changes who may read this by nothing at all.
  //
  // Same keys for the list and the single-record read: a record fetched by id is exactly as
  // sensitive as the same record in a page, so there is no weaker variant to offer.
  "GET /audit/logs": ["audit:read"],
  "GET /audit/logs/:id": ["audit:read"],
});
