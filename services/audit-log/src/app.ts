// Hono app: 2 write routes (internal-only), 2 read routes (audit:read gated), health.
//
// AUTHZ: none in this file. `policyGate` is mounted first and derives both authn (the trusted
// x-dub-user-id header) and authz from POLICY_TABLE (src/policy-table.ts), which lists every
// route below. The `app.use("/internal/*")` marker guard and the `requireAuth` /
// `requirePermission("audit:read")` pair on the reads are GONE — they are the table's INTERNAL
// and `["audit:read"]` rules now. Do NOT add a check back to a route or a handler: add the route
// to the table (test/policy-table.test.ts fails if you forget).
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { createDbClient, ulid } from "@dub/db";
import { dubErrorHandler, errors } from "@dub/errors";
import { dubContext } from "@dub/http";
import { HEADERS } from "@dub/observability";
import { policyGate, sharedAuthzGranter, type PermissionGranter } from "@dub/policy-gate";
import type { auditLog } from "@dub/types";
import type { AppBindings } from "./env";
import { SERVICE_NAME } from "./config";
import { POLICY_TABLE } from "./policy-table";
import { parseAuditRecordInput, assertSyncAction, parseAuditLogQuery, parseAuditIngest } from "./validation";
import { insertRecord, getById, queryLogs } from "./repo";

export interface AppOptions {
  /** Override the permission source (tests). Production derives one from SVC_IDENTITY. */
  authz?: PermissionGranter;
}

/**
 * THE authorization layer, as a thin per-request wrapper around the real `policyGate`.
 *
 * WHY a wrapper and not a one-line mount: `createApp()` runs once per isolate (index.ts), so
 * there is no `env` at mount time, while the granter needs the SVC_IDENTITY binding. The wrapper
 * builds the gate's dependencies from `c.env` and delegates — no decision logic is re-implemented
 * here. (Same shape as api-gateway's `gatewayPolicyGate`.)
 *
 * `sharedAuthzGranter` rather than `createAuthzGranter`: the decision cache is keyed per `env`, so
 * it survives across requests in the same isolate (ADR 0004). Building the granter per request is
 * cheap — only the cache is reused.
 *
 * The request id is read from the inbound header rather than from `dubCtx`, so the gate does not
 * depend on which middleware ran first.
 */
function auditPolicyGate(options: AppOptions): MiddlewareHandler<AppBindings> {
  return (c, next) => {
    const granted: PermissionGranter =
      options.authz ??
      ((userId, orgId, keys) => {
        const requestId = c.req.header(HEADERS.requestId);
        return sharedAuthzGranter(c.env, c.env.SVC_IDENTITY, {
          caller: SERVICE_NAME,
          ...(requestId ? { requestId } : {}),
        })(userId, orgId, keys);
      });
    const gate = policyGate({ service: SERVICE_NAME, table: POLICY_TABLE, granted });
    // The gate declares only `Variables` (it knows nothing about a service's Bindings), so the
    // two handler types are structurally compatible in one direction only. Cast once, here.
    return (gate as unknown as MiddlewareHandler<AppBindings>)(c, next);
  };
}

export function createApp(options: AppOptions = {}) {
  const app = new Hono<AppBindings>();

  app.onError(dubErrorHandler({ service: SERVICE_NAME }));

  // The authorization layer. First and only — mounted ahead of everything else, including
  // dubContext, so a denied request is refused before any other work happens. Nothing below
  // this line performs an authorization check.
  app.use("*", auditPolicyGate(options));

  app.use("*", dubContext({ allowGenerate: true }));

  const db = (c: Context<AppBindings>) =>
    createDbClient(c.env.DB, { namespace: "audit", requestId: c.get("dubCtx").requestId });

  // ---- health (INTERNAL in the table)
  app.get("/internal/health", (c) => c.json({ status: "ok", service: SERVICE_NAME }));

  // ---- write (sync, fail-close): only the 5 SYNC_AUDIT_ACTIONS are accepted here.
  app.post("/internal/log", async (c) => {
    const body = await c.req.json().catch(() => null);
    const input = parseAuditRecordInput(body);
    assertSyncAction(input.action);
    // id = caller idempotency key (retry-safe) or a fresh bare ULID.
    const id = c.req.header(HEADERS.idempotencyKey) ?? ulid();
    await insertRecord(db(c), id, input);
    const res: auditLog.AuditLogWriteResponse = { id };
    return c.json(res, 201);
  });

  // ---- write (async ingest, open catalog): the free-tier @dub/freeq outbox drain forwards
  // each due row here. Two accepted shapes (see parseAuditIngest): the canonical
  // AuditRecordEnvelopeV1 that current producers enqueue, AND a LEGACY FLAT AuditRecordInput
  // from the pre-fix auth-outbox producer (backward-compat so the pending backlog drains).
  // Unlike /internal/log there is NO SYNC_AUDIT_ACTIONS gate: this is the landing route for
  // the open-vocabulary async actions (auth.session.login, auth.session.logout, ...). The id
  // (envelope id, or a deterministic content hash for flat rows) is the idempotency key;
  // insertRecord is INSERT OR IGNORE so at-least-once re-delivery is safe. A 4xx (bad body)
  // or 5xx (DB) is non-2xx, which the drain treats as failure -> the row stays pending and
  // retries (never lost).
  app.post("/internal/audit-async", async (c) => {
    const body = await c.req.json().catch(() => null);
    const { id, input } = await parseAuditIngest(body);
    await insertRecord(db(c), id, input);
    const res: auditLog.AuditLogWriteResponse = { id };
    return c.json(res, 202);
  });

  // ---- read: ["audit:read"] in the table.
  app.get("/audit/logs", async (c) => {
    const query = parseAuditLogQuery(c.req.query());
    const page = await queryLogs(db(c), query);
    return c.json(page);
  });

  app.get("/audit/logs/:id", async (c) => {
    const record = await getById(db(c), c.req.param("id"));
    if (!record) throw errors.notFound("audit_log", c.req.param("id"));
    return c.json(record);
  });

  return app;
}
