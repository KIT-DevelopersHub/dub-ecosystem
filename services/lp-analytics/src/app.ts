// Hono app — thin HTTP adapter over LpService. The gateway strips API_PREFIX and forwards
// /lp/* here. AUTHZ: none in this file. `policyGate` is mounted first and decides every route
// from src/policy-table.ts (LP管理 view = read the numbers, edit = issue / pause 流入URL,
// edit + lp:publish = switch the version live on the public site; /lp/internal/* = s2s only).
// /lp/internal/visits is the public beacon landing, reached via the gateway's
// POST /api/v1/public/lp-visits which sanitizes + classifies before forwarding.
import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { dubContext, type RequestContext } from "@dub/http";
import { dubErrorHandler, errors } from "@dub/errors";
import { policyGate } from "@dub/policy-gate";
import { POLICY_TABLE } from "./policy-table";
import { LpService } from "./service";
import { ProposalService } from "./proposals";
import { TicketService } from "./tickets";
import type { AppDeps, IngestVisitRequest, LpDevice, ReqCtx } from "./types";

const DEVICES: ReadonlySet<LpDevice> = new Set(["mobile", "desktop", "bot", "unknown"]);
const FIELD_MAX = 200;

function reqCtx(c: Context): ReqCtx {
  const ctx = c.get("dubCtx") as RequestContext | undefined;
  const requestId = ctx?.requestId ?? c.req.header("x-dub-request-id") ?? "";
  const userId = ctx?.userId ?? c.req.header("x-dub-user-id");
  if (!userId) throw errors.unauthenticated("x-dub-user-id absent");
  return { requestId, userId };
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw errors.validationFailed([{ field: "body", reason: "invalid_json" }]);
  }
}

const optStr = (v: unknown): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, FIELD_MAX) : null;

/** Defense in depth: the gateway already sanitized, but this route trusts no shape. */
function parseIngest(body: unknown): IngestVisitRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const visitorKey = optStr(b.visitorKey);
  const device = b.device as LpDevice;
  if (!visitorKey || !DEVICES.has(device)) {
    throw errors.validationFailed([{ field: visitorKey ? "device" : "visitorKey", reason: "invalid" }]);
  }
  return {
    source: optStr(b.source),
    path: optStr(b.path),
    lpVersion: optStr(b.lpVersion),
    referrerHost: optStr(b.referrerHost),
    country: optStr(b.country),
    device,
    visitorKey,
  };
}

export function createApp(deps: AppDeps): Hono {
  const svc = new LpService(deps);
  const tickets = new TicketService(deps);
  const proposals = new ProposalService(deps);
  const app = new Hono();

  app.onError(dubErrorHandler({ service: "lp-analytics" }));
  app.use("*", dubContext({ allowGenerate: true }));
  app.use("*", policyGate({ service: "lp-analytics", table: POLICY_TABLE, granted: deps.authz }) as MiddlewareHandler);

  app.get("/health", (c) => c.json({ status: "ok", service: "lp-analytics" }));

  // ---- internal-only (s2s): INTERNAL in the policy table.
  app.post("/lp/internal/visits", async (c) => {
    await svc.ingestVisit(parseIngest(await readJson(c)));
    return c.body(null, 204);
  });
  // The public LP Worker asks which version to serve (service binding, x-dub-internal only;
  // no user / request id needed). Read-only, one row.
  app.get("/lp/internal/publish", async (c) => c.json({ versionId: (await svc.getPublish()).versionId }));
  // チケット購入 (public LP Worker → service binding). Webhook reads the raw body first:
  // the Stripe signature covers the exact bytes.
  app.get("/lp/internal/tickets", async (c) => c.json(await tickets.getPublic()));
  app.post("/lp/internal/tickets/checkout", async (c) => c.json(await tickets.checkout(await readJson(c))));
  app.post("/lp/internal/tickets/coupon", async (c) => c.json(await tickets.checkCoupon(await readJson(c))));
  app.post("/lp/internal/tickets/confirm", async (c) => c.json(await tickets.confirm(await readJson(c))));
  app.post("/lp/internal/tickets/stripe-webhook", async (c) => {
    const raw = await c.req.text();
    return c.json(await tickets.webhook(raw, c.req.header("stripe-signature")));
  });
  // 登壇者募集 (public LP Worker → service binding).
  app.get("/lp/internal/proposals", async (c) => c.json(await proposals.getPublic()));
  app.post("/lp/internal/proposals/submit", async (c) => c.json(await proposals.submit(await readJson(c)), 201));

  // ---- user routes (signed-in; LP管理 view / edit / edit + lp:publish per the policy table) ----
  app.get("/lp/stats", async (c) => c.json(await svc.getStats(c.req.query())));
  app.get("/lp/site-traffic", async (c) => c.json(await svc.getSiteTraffic(c.req.query())));
  app.get("/lp/visits", async (c) => c.json(await svc.listVisits(c.req.query())));
  app.get("/lp/links", async (c) => c.json(await svc.listLinks(c.req.query())));
  app.post("/lp/links", async (c) => c.json(await svc.createLink(reqCtx(c), await readJson(c), c.req.query()), 201));
  app.patch("/lp/links/:id", async (c) =>
    c.json(await svc.setLinkActive(c.req.param("id"), await readJson(c), c.req.query())),
  );
  app.get("/lp/publish", async (c) => c.json(await svc.getPublish()));
  app.post("/lp/publish", async (c) => c.json(await svc.setPublish(reqCtx(c), await readJson(c))));

  // チケット: 販売 on/off は公開切り替えと同じ lp:publish。購入者一覧は個人情報なので edit。
  app.get("/lp/tickets", async (c) => c.json(await tickets.getState()));
  app.post("/lp/tickets/enabled", async (c) => c.json(await tickets.setEnabled(reqCtx(c), await readJson(c))));
  app.post("/lp/tickets/cta", async (c) => c.json(await tickets.setCta(reqCtx(c), await readJson(c))));
  app.post("/lp/tickets/fields", async (c) => c.json(await tickets.setFields(reqCtx(c), await readJson(c))));
  app.post("/lp/tickets/types", async (c) => c.json(await tickets.createType(await readJson(c)), 201));
  app.patch("/lp/tickets/types/:id", async (c) =>
    c.json(await tickets.patchType(c.req.param("id"), await readJson(c))),
  );
  app.get("/lp/tickets/orders", async (c) => c.json(await tickets.listOrders(c.req.query())));
  // 要確認 -> 支払い済み の確定はお金と券を結び付ける操作なので、販売 on/off と同じ lp:publish。
  app.post("/lp/tickets/orders/:id/approve", async (c) =>
    c.json(await tickets.approve(reqCtx(c), c.req.param("id"))),
  );

  // 無料券のクーポン: コードは券と同じ価値を持つので、一覧（コードが見える）も発行・停止も販売 on/off と同じ lp:publish。
  app.get("/lp/tickets/coupons", async (c) => c.json(await tickets.listCoupons()));
  app.post("/lp/tickets/coupons", async (c) => c.json(await tickets.createCoupon(reqCtx(c), await readJson(c)), 201));
  app.patch("/lp/tickets/coupons/:id", async (c) =>
    c.json(await tickets.setCouponActive(reqCtx(c), c.req.param("id"), await readJson(c))),
  );

  // 登壇者募集: 募集 on/off はチケット販売と同じ lp:publish。応募一覧は個人情報なので edit。
  app.get("/lp/proposals", async (c) => c.json(await proposals.getState()));
  app.post("/lp/proposals/enabled", async (c) => c.json(await proposals.setEnabled(reqCtx(c), await readJson(c))));
  app.post("/lp/proposals/fields", async (c) => c.json(await proposals.setFields(reqCtx(c), await readJson(c))));
  app.get("/lp/proposals/submissions", async (c) => c.json(await proposals.list(c.req.query())));
  app.patch("/lp/proposals/submissions/:id", async (c) =>
    c.json(await proposals.setStatus(reqCtx(c), c.req.param("id"), await readJson(c))),
  );

  return app;
}
