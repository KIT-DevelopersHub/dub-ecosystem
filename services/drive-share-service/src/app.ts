// Hono app (internal paths — the gateway strips API_PREFIX, so routes start at
// /driveshare). Same contract for external (via api-gateway binding SVC_DRIVE_SHARE)
// and internal Service-Binding callers.
//
// AUTHZ: none in this file. `policyGate` is mounted first and derives both authn (the
// trusted x-dub-user-id header) and authz from POLICY_TABLE (src/policy-table.ts), which
// lists every route below. Handlers therefore assume an authorized caller and read it with
// `c.get("userId")`. Do NOT add a permission check to a route or a handler — add the route
// to the table (test/policy-table.test.ts fails if you forget).
// Deps are injected so the whole surface is unit-testable without a live Worker env.
import { Hono } from "hono";
import type { Context } from "hono";
import { errors, dubErrorHandler } from "@dub/errors";
import { policyGate, type PermissionGranter, type PolicyGateVars } from "@dub/policy-gate";
import type { DriveShareService } from "./service";
import type { RoleGrantsService } from "./role-grants-service";
import type { GoogleAccountService } from "./google-account";
import type { MeetingsService } from "./meetings-service";
import type { AttendanceService } from "./attendance-service";
import type { GoogleLinkService } from "./google-link";
import type { RoleFollowService } from "./role-follow";
import type { MinutesService } from "./meet-minutes";
import type { TeireiService } from "./teirei-service";
import { common, identity } from "@dub/types";
import { POLICY_TABLE } from "./policy-table";
import type {
  CompleteGoogleConnectRequest,
  CreateRoleGrantRequest,
  GrantPermissionRequest,
  SetLinkSharingRequest,
  StartGoogleConnectRequest,
  SwitchGoogleAccountRequest,
  UpdatePermissionRequest,
} from "./types";

export interface AppDeps {
  service: DriveShareService;
  /** Role-based sharing fan-out (built per request with the acting user's roster view). */
  roleGrants: RoleGrantsService;
  /** The Google accounts the service can act as + the admin add/switch flow. */
  googleAccount: GoogleAccountService;
  /** Which of the requested permission keys the caller holds (identity /authz/check). */
  authz: PermissionGranter;
  /** カレンダー > ミーティング (gateway segment /meetings). Lazy so non-meeting routes never pay
   *  for its wiring. */
  meetings: () => Promise<MeetingsService>;
  /** 定例の出席 (join from Dub, 人事 report / corrections). */
  attendance: () => AttendanceService;
  /** 「Googleと連携」 (Meet attendance matches the member automatically). */
  googleLink: () => GoogleLinkService;
  /** Role follow (called synchronously by identity) + the role-grant backfill. Lazy, like meetings. Absent (tests that
   *  do not exercise it) = those two routes answer 503. */
  roleFollow?: () => RoleFollowService;
  /** 議事録 (GET /meetings/:id/minutes). Absent = that route answers 503. */
  minutes?: () => MinutesService;
  /** 定例 Meeting (/meetings/teirei): カレンダーの定例 × Drive の議事録・資料。Absent = those routes answer 503. */
  teirei?: () => TeireiService;
}

type Vars = PolicyGateVars;

async function parseBody<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw errors.validationFailed([{ field: "body", reason: "invalid_json" }]);
  }
}

export function createApp(deps: AppDeps): Hono<{ Variables: Vars }> {
  const app = new Hono<{ Variables: Vars }>();
  const roleFollow = (): RoleFollowService => {
    if (!deps.roleFollow) throw errors.upstreamUnavailable("role-follow");
    return deps.roleFollow();
  };
  app.onError(dubErrorHandler({ service: "drive-share-service" }));

  // The authorization layer. First and only — every route below is gated by POLICY_TABLE.
  app.use("*", policyGate({ service: "drive-share-service", table: POLICY_TABLE, granted: deps.authz }));

  // ---- liveness (INTERNAL in the table: reachable only over a Service Binding carrying
  // x-dub-internal, which is exactly how app-health-monitor probes it). ----
  app.get("/internal/health", (c) => c.json({ status: "ok", service: "drive-share-service" }));

  // ---- reads ----
  app.get("/driveshare/files", async (c) => {
    const q = c.req.query();
    return c.json(
      await deps.service.listFiles({
        ...(q.folderId ? { folderId: q.folderId } : {}),
        ...(q.q ? { q: q.q } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit !== undefined ? { limit: Number(q.limit) } : {}),
      }),
    );
  });

  app.get("/driveshare/files/:id/permissions", async (c) => {
    return c.json(await deps.service.listPermissions(c.req.param("id")));
  });

  // ---- role-based sharing reads ----
  // All grants in the org — the file list renders role chips from this.
  app.get("/driveshare/role-grants", async (c) => {
    return c.json({ items: await deps.roleGrants.listAll() });
  });

  // Grants for one file — the detail panel.
  app.get("/driveshare/files/:id/role-grants", async (c) => {
    return c.json({ items: await deps.roleGrants.listByFile(c.req.param("id")) });
  });

  // Actual sharing vs the file's role grants (shares outside the roles, wrong role, missing).
  app.get("/driveshare/files/:id/drift", async (c) => {
    return c.json(await deps.roleGrants.drift(c.req.param("id")));
  });

  // ---- writes ----
  app.post("/driveshare/files/:id/permissions", async (c) => {
    const body = await parseBody<GrantPermissionRequest>(c);
    const permission = await deps.service.grant(c.req.param("id"), body);
    return c.json({ permission }, 201);
  });

  app.patch("/driveshare/files/:id/permissions/:permId", async (c) => {
    const body = await parseBody<UpdatePermissionRequest>(c);
    const permission = await deps.service.updateRole(c.req.param("id"), c.req.param("permId"), body);
    return c.json({ permission });
  });

  app.delete("/driveshare/files/:id/permissions/:permId", async (c) => {
    await deps.service.revoke(c.req.param("id"), c.req.param("permId"));
    return c.json({ revoked: true });
  });

  // ---- role-based sharing writes ----
  // UPSERT a role→file grant, then non-destructively fan out to the role's members.
  app.post("/driveshare/files/:id/role-grants", async (c) => {
    const body = await parseBody<CreateRoleGrantRequest>(c);
    const grant = await deps.roleGrants.apply(c.req.param("id"), c.get("userId"), body.roleId, body.driveRole);
    return c.json(grant, 201);
  });

  // Revoke a role→file grant: delete only the permissions we created (guarded), drop rows.
  app.delete("/driveshare/files/:id/role-grants/:roleId", async (c) => {
    await deps.roleGrants.revoke(c.req.param("id"), c.req.param("roleId"));
    return c.body(null, 204);
  });

  // Reconcile a grant against current role membership (add new, remove departed).
  app.post("/driveshare/files/:id/role-grants/:roleId/reapply", async (c) => {
    const cursor = c.req.query("cursor");
    return c.json(await deps.roleGrants.reapply(c.req.param("id"), c.req.param("roleId"), cursor));
  });

  // The one-off backfill: every role grant (Drive + ミーティング) against current members.
  // Dry-run unless the body says { "dryRun": false }; repeat while applied.remaining > 0.
  app.post("/driveshare/role-grants/reconcile", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await roleFollow().reconcile(body));
  });

  // identity-roster calls this synchronously inside every role membership change (Drive共有 and
  // ミーティング invitations follow the user right then). What did not finish comes back in `problems`.
  app.post("/internal/role-membership", async (c) => {
    const body = await c.req.json().catch(() => null);
    return c.json(await roleFollow().handle(body));
  });

  // The freeq redelivery of a notice whose synchronous call above failed (freeq-drain, #908).
  // 503 while a retry can still finish it, so the outbox row is retried with backoff.
  app.post(identity.ROLE_MEMBERSHIP_ASYNC_PATH, async (c) => {
    const body = await c.req.json().catch(() => null);
    const res = await roleFollow().handle(body);
    return c.json(res, res.retry ? 503 : 200);
  });

  // ---- link sharing on/off ----
  app.put("/driveshare/files/:id/link", async (c) => {
    const body = await parseBody<SetLinkSharingRequest>(c);
    return c.json(await deps.service.setLinkSharing(c.req.param("id"), body));
  });

  // ---- Google accounts the service acts as (Drive共有 > 設定 > Google アカウント; admin only) ----
  app.get("/driveshare/google-account", async (c) => c.json(await deps.googleAccount.status()));

  app.post("/driveshare/google-account/connect", async (c) => {
    const body = await parseBody<Partial<StartGoogleConnectRequest>>(c);
    return c.json(await deps.googleAccount.startConnect(c.get("userId"), body.redirectUri, body.loginHint));
  });

  app.post("/driveshare/google-account/callback", async (c) => {
    const body = await parseBody<Partial<CompleteGoogleConnectRequest>>(c);
    return c.json(await deps.googleAccount.completeConnect(c.get("userId"), body));
  });

  app.post("/driveshare/google-account/active", async (c) => {
    const body = await parseBody<Partial<SwitchGoogleAccountRequest>>(c);
    return c.json(await deps.googleAccount.switchTo(c.get("userId"), body.accountId));
  });

  app.delete("/driveshare/google-account/accounts/:id", async (c) =>
    c.json(await deps.googleAccount.remove(c.req.param("id"))),
  );

  // ---- カレンダー > ミーティング (gateway segment /meetings; same shared Google account) ----
  // ---- 定例 Meeting (/meetings/teirei, app:teirei:*) — registered before /meetings/:id ----
  const teireiSvc = (): TeireiService => {
    if (!deps.teirei) throw errors.upstreamUnavailable("teirei");
    return deps.teirei();
  };
  app.get("/meetings/teirei", async (c) => {
    const userId = c.get("userId");
    const held = await deps.authz(userId, common.DUB_DEFAULT_ORG_ID, ["app:teirei:edit"]);
    return c.json(await teireiSvc().list({ userId, editor: held.includes("app:teirei:edit") }));
  });
  app.put("/meetings/teirei/:meetingId/settings", async (c) =>
    c.json(await teireiSvc().updateSettings(c.req.param("meetingId"), await parseBody<unknown>(c), c.get("userId"))),
  );
  app.post("/meetings/teirei/:meetingId/docs/:date/:kind", async (c) =>
    c.json(await teireiSvc().create(c.req.param("meetingId"), c.req.param("date"), c.req.param("kind"), await parseBody<unknown>(c), c.get("userId")), 201),
  );
  app.put("/meetings/teirei/:meetingId/docs/:date/:kind", async (c) =>
    c.json(await teireiSvc().link(c.req.param("meetingId"), c.req.param("date"), c.req.param("kind"), await parseBody<unknown>(c), c.get("userId"))),
  );
  app.get("/meetings/teirei/:meetingId/agenda/:date", async (c) =>
    c.json(await teireiSvc().getAgenda(c.req.param("meetingId"), c.req.param("date"))),
  );
  app.put("/meetings/teirei/:meetingId/agenda/:date", async (c) =>
    c.json(await teireiSvc().updateAgenda(c.req.param("meetingId"), c.req.param("date"), await parseBody<unknown>(c), c.get("userId"))),
  );
  app.delete("/meetings/teirei/:meetingId/docs/:date/:kind", async (c) => {
    await teireiSvc().unlink(c.req.param("meetingId"), c.req.param("date"), c.req.param("kind"));
    return c.body(null, 204);
  });

  // Who the caller is, for the meetings routes. The gate only proves 閲覧 + (meetings_view | meetings_own); here the
  // keys decide HOW MUCH. A caller with カレンダー 編集 + meetings_edit may touch any meeting (the former rule);
  // anyone else the gate let in holds meetings_own only: their own meetings, individual members as targets.
  // `onlyFor` on reads: meetings_own without meetings_edit sees the meetings they made or are invited to.
  const meetingsScope = async (c: Context<{ Variables: Vars }>) => {
    const userId = c.get("userId");
    const held = new Set(
      await deps.authz(userId, common.DUB_DEFAULT_ORG_ID, ["app:calendar:edit", "calendar:meetings_edit", "calendar:meetings_own"]),
    );
    const edit = held.has("calendar:meetings_edit");
    return {
      userId,
      /** Write as an owner only (not a full editor). */
      ownOnly: !(edit && held.has("app:calendar:edit")),
      /** Read as a member sees meetings. */
      onlyFor: !edit && held.has("calendar:meetings_own") ? userId : undefined,
    };
  };

  app.get("/meetings", async (c) => c.json(await (await deps.meetings()).list((await meetingsScope(c)).onlyFor)));

  app.get("/meetings/targets", async (c) => c.json(await (await deps.meetings()).targets(c.get("userId"))));

  app.post("/meetings", async (c) => {
    const body = await parseBody<unknown>(c);
    const { userId, ownOnly } = await meetingsScope(c);
    return c.json(await (await deps.meetings()).create(userId, body, ownOnly), 201);
  });

  // Reconcile invitations / calendar shares with role membership now (the alarm does it hourly).
  app.post("/meetings/sync", async (c) => {
    const { complete: _complete, quotaPausedUntil: _paused, aclContinueMs: _continue, ...res } = await (await deps.meetings()).sync();
    return c.json(res);
  });

  // 参加者を再同期: this one meeting's attendees now, with who still cannot be invited.
  app.post("/meetings/:id/sync", async (c) => {
    const { userId, ownOnly } = await meetingsScope(c);
    return c.json(await (await deps.meetings()).syncOne(c.req.param("id"), ownOnly ? userId : undefined));
  });

  app.patch("/meetings/:id", async (c) => {
    const body = await parseBody<unknown>(c);
    const { userId, ownOnly } = await meetingsScope(c);
    return c.json(await (await deps.meetings()).update(c.req.param("id"), body, userId, ownOnly));
  });

  app.delete("/meetings/:id", async (c) => {
    const { userId, ownOnly } = await meetingsScope(c);
    await (await deps.meetings()).remove(c.req.param("id"), ownOnly ? userId : undefined);
    return c.body(null, 204);
  });

  // Who is invited and their answers in Google Calendar (?date= one occurrence of a series).
  app.get("/meetings/:id/attendees", async (c) => c.json(await (await deps.meetings()).attendees(c.req.param("id"), c.req.query("date"), (await meetingsScope(c)).onlyFor)));

  // The Meet transcript / notes read after the meeting (本文は D1 だけ。Drive では共有しない).
  // Route is AUTHENTICATED; the instance check (creator / invited / meetings_edit holder) is the service's.
  app.get("/meetings/:id/minutes", async (c) => {
    if (!deps.minutes) throw errors.upstreamUnavailable("minutes");
    const userId = c.get("userId");
    const held = await deps.authz(userId, common.DUB_DEFAULT_ORG_ID, ["calendar:meetings_edit"]);
    return c.json(await deps.minutes().list(userId, c.req.param("id"), { editor: held.includes("calendar:meetings_edit") }));
  });

  // ---- 定例の出席 (same gateway segment /meetings) ----
  // The caller opens the Meet from Dub: recorded present when it is a 定例 within its window.
  app.post("/meetings/:id/join", async (c) => c.json(await deps.attendance().join(c.get("userId"), c.req.param("id"))));

  app.get("/meetings/me/regulars", async (c) => c.json(await deps.attendance().myRegulars(c.get("userId"))));

  app.get("/meetings/attendance", async (c) => {
    const q = c.req.query();
    return c.json(await deps.attendance().report({ ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}) }));
  });

  // Read Meet participant records now (the scheduled job does it hourly).
  app.post("/meetings/attendance/ingest", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await deps.attendance().ingest(body));
  });

  // 人事 confirms who a Meet participant (Google account id) is — remembered for next time.
  app.put("/meetings/attendance/links/:googleUserId", async (c) => {
    const body = await parseBody<unknown>(c);
    return c.json(await deps.attendance().confirm(c.get("userId"), c.req.param("googleUserId"), body));
  });

  app.delete("/meetings/attendance/links/:googleUserId", async (c) => c.json(await deps.attendance().unlink(c.req.param("googleUserId"))));

  app.put("/meetings/attendance/settings", async (c) => {
    const body = await parseBody<unknown>(c);
    return c.json(await deps.attendance().updateSettings(c.get("userId"), body));
  });

  // 「Googleと連携」 (the caller's own Google account id).
  app.post("/meetings/me/google-link/start", async (c) => {
    const body = await parseBody<unknown>(c);
    return c.json(await deps.googleLink().start(c.get("userId"), body));
  });

  app.post("/meetings/me/google-link/callback", async (c) => {
    const body = await parseBody<unknown>(c);
    return c.json(await deps.googleLink().complete(c.get("userId"), body));
  });

  app.put("/meetings/:id/attendance/:date/:userId", async (c) => {
    const body = await parseBody<unknown>(c);
    return c.json(await deps.attendance().set(c.get("userId"), c.req.param("id"), c.req.param("date"), c.req.param("userId"), body));
  });

  return app;
}
