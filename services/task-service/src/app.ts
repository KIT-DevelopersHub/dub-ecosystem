// task-service HTTP surface (Hono). Built from injected Deps so it is fully
// testable without the Cloudflare runtime. Routes follow the P0a design and the FROZEN
// @dub/types task namespace + P0b decisions (themes 1/3/6/9/13).
//
// AUTHZ — two layers, and both live in known places:
//
//  1. ENTRY LAYER (type-level): `policyGate` is mounted FIRST and derives both authn and the
//     "does this caller hold the key at all" decision from POLICY_TABLE
//     (src/policy-table.ts), which lists every route below. There is no `requireAuth`, no
//     `deps.authz.require(...)` per route, and no hand-rolled x-dub-internal middleware left
//     in this file. Do NOT add one — add the route to the table instead
//     (test/policy-table.test.ts fails if you forget).
//
//  2. INSTANCE LAYER (this file): the decisions that need the request's DATA, which a static
//     table cannot express — `includeArchived` demanding `task:delete`, the self-scoping of a
//     bare `GET /tasks`, `origin` being service-only, the origin=github protected fields,
//     the same-team dependency constraint and who may edit ONE task (#881 assertCanEditTask). Those stay here, next to the row they judge. See
//     packages/policy-gate/src/gate.ts's "NOT this layer's job" note and
//     docs/policy-coverage-inventory.md §3(d).
import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { dubErrorHandler, errors, type FieldError } from "@dub/errors";
import { extractContext, type RequestContext } from "@dub/http";
import { newId, nowIso } from "@dub/db";
import { policyGate, type PermissionGranter, type PolicyGateVars } from "@dub/policy-gate";
import type { DubEventEnvelope } from "@dub/events";
import type { common, auditLog, identity } from "@dub/types";
// value import: needs the runtime DEPENDENCY_REJECT_REASONS constant (also gives the
// `task.*` types). Mirrors validate.ts using `task.TASK_STATUS_TRANSITIONS`.
import { task } from "@dub/types";
import type { Deps } from "./deps";
import { POLICY_TABLE } from "./policy-table";
import { taskErrors } from "./errors";
import { resolvePrincipal, resolveServicePrincipal, isServiceRole, actorIdOf, type Principal } from "./principal";
import { emit, type EventSpec } from "./events";
import { dispatchEvent } from "./consumer";
import { validateDependencies } from "@dub/gantt-calc";
import {
  assertStatusTransition,
  checkTitle,
  checkIso,
  checkPriority,
  checkStatusValue,
  checkOptString,
  normalizeLimit,
  assertValid,
  PROTECTED_ORIGIN_FIELDS,
} from "./validate";
import { decodeCursor, type ListFilter } from "./repo";

/** 担当 (人 or チーム) が無いときの field error。作成と、更新後に空になる PATCH で返す。 */
const ASSIGNEE_REQUIRED: FieldError = {
  field: "assigneeId",
  reason: "required",
  message: "assigneeId or assigneeTeamId is required",
};

function ctxOf(c: Context): RequestContext {
  return extractContext(c.req.raw.headers, { allowGenerate: true });
}

/** `:id` of a shared handler (an untyped Context loses the route's param typing). Every
 *  route it is mounted on has `:id`, so a miss is a wiring bug, not a client error. */
function taskIdParam(c: Context): string {
  const id = c.req.param("id");
  if (!id) throw new Error("task-service: handler mounted on a route without :id");
  return id;
}

async function readJson<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw errors.validationFailed([{ field: "body", reason: "invalid_json" }]);
  }
}

function auditRecord(
  action: string,
  actorId: string | null,
  orgId: string,
  requestId: string,
  resourceId: string,
  details: Record<string, unknown> | null,
): auditLog.AuditRecordInput {
  return {
    action,
    actorId,
    orgId,
    result: "success",
    resourceType: "task",
    resourceId,
    details,
    requestId,
    occurredAt: nowIso(),
  };
}

/**
 * THE authorization layer: `policyGate` over POLICY_TABLE, with one service-specific seam.
 *
 * WHY the wrapper instead of a bare `policyGate({...})` mount: task-service has a SERVICE
 * principal (principal.ts) — a Service-Binding call carrying `x-dub-internal` + an
 * allow-listed `x-dub-caller` and NO user id. github-sync is the live caller: it imports and
 * reconciles GitHub issues as tasks with `sysCtx(requestId)`, i.e. deliberately no acting
 * user (`services/github-sync/src/engine/sync.ts`). The removed `Authorizer` let that
 * principal through every key check; the gate's vocabulary cannot express it, because it is
 * not a KEY fact — there is no OR form and `INTERNAL` is never a substitute for a key
 * (rule.ts). Writing these routes as `INTERNAL` would be a lie (they are the externally
 * reachable task API); dropping the principal would 401 every GitHub import.
 *
 * So it is expressed through the two ports the gate already provides, which is exactly what
 * each one is for — and NOT as a second authorization check, of which there are none left:
 *
 *   - `actor`      AUTHENTICATION: who is calling? `service:<caller>`, already this service's
 *                  own name for it (`actorIdOf`, and the id written into every audit record).
 *   - `granted`    the key facts: a service principal holds every task key, which is the
 *                  pre-migration behaviour verbatim — neither widened nor narrowed.
 *
 * The principal is resolved per request from the headers, never sniffed out of the actor
 * STRING, so no `x-dub-user-id` value can impersonate a service. The table still states the
 * keys every external caller needs, which is what a reviewer reads it for.
 */
function taskPolicyGate(deps: Deps): MiddlewareHandler {
  const allKeysHeld: PermissionGranter = (_userId, _orgId, keys) => Promise.resolve(keys);
  return (c, next) => {
    const service = resolveServicePrincipal(c, deps.config.serviceCallers);
    const gate = policyGate({
      service: "task-service",
      table: POLICY_TABLE,
      orgId: deps.config.orgId,
      granted: service ? allKeysHeld : deps.authz,
      ...(service ? { actor: () => actorIdOf(service) } : {}),
    });
    return gate(c, next);
  };
}

export function buildApp(deps: Deps): Hono<{ Variables: PolicyGateVars }> {
  const app = new Hono<{ Variables: PolicyGateVars }>();
  app.onError(dubErrorHandler({ service: "task-service" }));

  const { config } = deps;

  const principalOf = (c: Context): Principal => resolvePrincipal(c, config.serviceCallers);

  /**
   * INSTANCE-LAYER key question: does this caller hold one EXTRA key the request's data
   * demands? Only `GET /tasks?includeArchived=true` needs it (§3(d)) — the table cannot say
   * "this key, but only when a query param is set". A service principal holds everything,
   * same as the entry layer.
   */
  const holdsKey = async (c: Context, key: identity.PermissionKey): Promise<boolean> => {
    const principal = principalOf(c);
    if (principal.kind === "service") return true;
    return (await deps.authz(principal.userId, config.orgId, [key])).includes(key);
  };

  /**
   * INSTANCE LAYER (#881): may this caller edit THIS task? The table already demanded
   * `task:write` (or the calendar key); here the row decides (`task.canEditTask` in
   * @dub/types, FE4 renders the same): 個人担当 ⇒ that person only, チーム担当 ⇒ that team's
   * members, 担当なし ⇒ the creator; `task:edit_all` (admin / maintainer) edits everything.
   * Service principals (github-sync) edit everything, as at the entry layer. Cheapest first:
   * row-only check → edit_all (auth-client cache) → the caller's teams (one member-service
   * `GET /members/me/mention-teams`, only for a team-assigned task).
   */
  const assertCanEditTask = async (c: Context, t: task.Task): Promise<void> => {
    const principal = principalOf(c);
    if (principal.kind === "service") return;
    if (task.canEditTask(t, { userId: principal.userId }, false)) return;
    if (await holdsKey(c, task.TASK_EDIT_ALL_KEY)) return;
    if (task.taskEditTeamId(t) !== null) {
      const teamIds = await deps.member.myTeamIds(ctxOf(c));
      if (task.canEditTask(t, { userId: principal.userId, teamIds }, false)) return;
    }
    throw errors.forbidden("permission denied: task:edit_all", {
      reason: "not_task_assignee",
      required: [task.TASK_EDIT_ALL_KEY],
      missing: [task.TASK_EDIT_ALL_KEY],
    });
  };

  // The authorization layer. First and only — every route below is gated by POLICY_TABLE,
  // including GET /health and the INTERNAL landing route (which is why the hand-rolled
  // `/internal/*` marker middleware is gone: the marker check IS the INTERNAL rule now, so
  // the route is visible in the table rather than invisible to a reader of it).
  app.use("*", taskPolicyGate(deps));

  app.get("/health", (c) => c.json({ ok: true, service: "task-service" }));

  // ---- GET /internal/goal-metrics (目標管理の実績: チーム別の件数) ----
  app.get("/internal/goal-metrics", async (c) => {
    const week = c.req.query("week");
    if (week !== undefined) {
      // 月曜 (JST) の日付 YYYY-MM-DD。月曜でない日付は 400
      const ok = /^\d{4}-\d{2}-\d{2}$/.test(week) && new Date(`${week}T00:00:00Z`).getUTCDay() === 1;
      if (!ok) throw errors.validationFailed([{ field: "week", reason: "invalid" }]);
      return c.json({ teams: await deps.repo.teamWeekCounts(week) });
    }
    const month = c.req.query("month");
    if (!month || !/^\d{4}-\d{2}$/.test(month)) throw errors.validationFailed([{ field: "month", reason: "invalid" }]);
    return c.json({ teams: await deps.repo.teamMonthCounts(month) });
  });

  // ---- GET /internal/tasks/assignees?eventId= (通知の宛先決め・T-1688) ----
  // event-service の内部の参加者経路が、イベントの担当者 ID を引く。外向きの GET /tasks は task:read
  // （ユーザーの鍵）が要り、freeq の drain 経由の通知はユーザーが無いので 401 になっていた。
  // ここは INTERNAL（印だけ・鍵なし）で、返すのは担当者 ID の一覧だけ（タスクの中身は返さない）。
  app.get("/internal/tasks/assignees", async (c) => {
    const eventId = c.req.query("eventId");
    if (!eventId) throw errors.validationFailed([{ field: "eventId", reason: "required" }]);
    return c.json({ userIds: await deps.repo.listAssigneeIdsByEvent(eventId) });
  });

  // ---- POST /internal/events-async (free-tier consumer landing route) ----
  // Free-plan replacement for the dub-q-evt-task Queue consumer: event-service's own
  // @dub/freeq drain POSTs each due event.archived envelope here. Runs the SAME
  // compensation + envelope.id idempotency as the Queue path (dispatchEvent). A non-2xx
  // response tells the caller's drain to retry, so an event is never lost. task-service
  // does NOT call event-service back, so no event↔task cycle is reintroduced.
  app.post("/internal/events-async", async (c) => {
    const body = await readJson<Partial<DubEventEnvelope>>(c);
    if (!body || typeof body.name !== "string" || typeof body.id !== "string") {
      throw errors.validationFailed([{ field: "body", reason: "invalid_envelope" }]);
    }
    await dispatchEvent(deps, body as DubEventEnvelope);
    return c.json({ ok: true }, 202);
  });

  // ---- GET /tasks/dependencies (LITERAL route registered before :id) ----
  app.get("/tasks/dependencies", async (c) => {
    const eventId = c.req.query("eventId");
    if (!eventId) throw errors.validationFailed([{ field: "eventId", reason: "required" }]);
    const items = await deps.repo.listDependenciesByEvent(eventId);
    // ListDependenciesResponse: edge id/type/lagDays are NOT here (frozen) — gantt
    // composes those. Shape is { items: TaskDependency[] }.
    const res: { items: task.TaskDependency[] } = { items };
    return c.json(res);
  });

  // ---- GET /tasks (list; cursor paging) ----
  app.get("/tasks", async (c) => {
    const principal = principalOf(c);

    const eventId = c.req.query("eventId");
    const assigneeId = c.req.query("assigneeId");
    // #882: team assignees (comma list). With assigneeId the two OR together (me ∪ my teams).
    const assigneeTeamIds = (c.req.queries("assigneeTeamId") ?? [])
      .flatMap((s) => s.split(","))
      .map((s) => s.trim())
      .filter(Boolean);
    const teamId = c.req.query("teamId");
    const createdById = c.req.query("createdById");
    const includeArchived = c.req.query("includeArchived") === "true";
    // INSTANCE LAYER: the table demands `task:read` for this route, but asking for ARCHIVED
    // rows is the higher-privileged read, so it demands `task:delete` on top (§4.1). Query-
    // dependent, hence here and not in POLICY_TABLE.
    if (includeArchived && !(await holdsKey(c, "task:delete"))) {
      throw errors.forbidden("permission denied: task:delete", {
        reason: "missing_permission",
        required: ["task:delete"],
        missing: ["task:delete"],
      });
    }

    // eventId may be omitted by: (a) a service-role caller (e.g. gantt-service building
    // a global chart, github-sync) — trusted internal reads; or (b) a user listing their
    // OWN tasks — assigned to them (担当) or issued by them (依頼), which scope to self so
    // the "My Tasks" hub never leaks other people's lists. Since tasks may be unlinked to
    // any event (判断44), a bare `GET /tasks` from a user for someone else is still gated.
    // (c) a user listing ONE team's tasks (カレンダーの「チームのタスクを表示」): a team is a
    // shared grouping, the same tasks every task:read holder already sees per event, so a
    // team scope is not a per-person list.
    // (d) a user listing ANOTHER member's tasks (カレンダーの「ユーザーを検索」). That is a
    // per-person list, so it needs identity:read on top — the key that already lets the
    // caller look that person up in the roster. Without it the old cross-user 403 holds.
    if (!eventId && !isServiceRole(principal)) {
      const isSelf =
        principal.kind === "user" &&
        (assigneeId === principal.userId || createdById === principal.userId);
      // a team-assignee scope is a team scope too (shared grouping, not a per-person list).
      const isTeam = principal.kind === "user" && (!!teamId || assigneeTeamIds.length > 0);
      const isPerson = principal.kind === "user" && !!(assigneeId || createdById);
      if (!isSelf && !isTeam && !isPerson) throw errors.validationFailed([{ field: "assigneeId", reason: "required" }]);
      if (!isSelf && !isTeam && !(await holdsKey(c, "identity:read"))) {
        throw errors.forbidden("permission denied: identity:read", {
          reason: "missing_permission",
          required: ["identity:read"],
          missing: ["identity:read"],
        });
      }
    }

    const statusRaw = (c.req.queries("status") ?? []).flatMap((s) => s.split(",")).filter(Boolean);
    const fe: FieldError[] = [];
    for (const s of statusRaw) checkStatusValue(s, fe);
    assertValid(fe);

    const cursorRaw = c.req.query("cursor");
    const filter: ListFilter = {
      includeArchived,
      limit: normalizeLimit(c.req.query("limit")),
      ...(eventId ? { eventId } : {}),
      ...(assigneeId ? { assigneeId } : {}),
      ...(assigneeTeamIds.length > 0 ? { assigneeTeamIds } : {}),
      ...(teamId ? { teamId } : {}),
      ...(createdById ? { createdById } : {}),
      ...(statusRaw.length > 0 ? { statuses: statusRaw as task.TaskStatus[] } : {}),
      ...(cursorRaw ? { cursorId: decodeCursor(cursorRaw) } : {}),
    };
    const page = await deps.repo.list(filter);
    const res: task.ListTasksResponse = { items: page.items, nextCursor: page.nextCursor };
    return c.json(res);
  });

  // ---- POST /tasks (create) ----
  // Handlers below are shared with the /tasks/calendar-events/* routes (policy-table.ts: the
  // same write, gated by カレンダー's 「予定を登録」 instead of マイタスク 編集).
  const createTask = async (c: Context) => {
    const ctx = ctxOf(c);
    const principal = principalOf(c);
    const body = await readJson<Partial<task.CreateTaskRequest>>(c);

    const fe: FieldError[] = [];
    checkTitle(body.title, fe);
    if (body.description !== undefined && body.description !== null && typeof body.description !== "string") {
      fe.push({ field: "description", reason: "invalid_type" });
    }
    checkPriority(body.priority, fe);
    checkIso(body.startAt, "startAt", fe);
    checkIso(body.dueAt, "dueAt", fe);
    if (body.assigneeId !== undefined && typeof body.assigneeId !== "string") {
      fe.push({ field: "assigneeId", reason: "invalid_type" });
    }
    checkOptString(body.assigneeTeamId, "assigneeTeamId", fe);
    // #882: 担当は人 XOR チーム。両方を同時に指定するのは矛盾なので 400。
    if (body.assigneeId && body.assigneeTeamId) {
      fe.push({ field: "assigneeTeamId", reason: "assignee_conflict", message: "assigneeId and assigneeTeamId are exclusive" });
    }
    // 担当は必須 (人 or チーム)。未割り当てのタスクは作れない。
    if (!body.assigneeId && !body.assigneeTeamId) fe.push(ASSIGNEE_REQUIRED);
    checkOptString(body.requesterId, "requesterId", fe);
    checkOptString(body.teamId, "teamId", fe);
    checkOptString(body.parentTaskId, "parentTaskId", fe);
    checkOptString(body.wbs, "wbs", fe);
    // eventId is now OPTIONAL (判断44). If present it must be a string; when omitted the
    // task is issued unlinked to any event. Only validate against event-service when set.
    if (body.eventId !== undefined && body.eventId !== null && typeof body.eventId !== "string") {
      fe.push({ field: "eventId", reason: "invalid_type" });
    }
    // origin is service-role only; a normal client specifying it is a 400.
    if (body.origin !== undefined && !isServiceRole(principal)) {
      fe.push({ field: "origin", reason: "not_allowed", message: "origin is service-role only" });
    }
    assertValid(fe);

    const eventId: common.EventId | null = body.eventId ?? null;
    if (eventId) {
      const ref = await deps.eventClient.getEvent(ctx, eventId);
      if (!ref) throw taskErrors.eventNotFound(eventId);
      if (ref.archivedAt) throw taskErrors.eventArchived(eventId);
    }

    if (body.assigneeId) {
      const exists = await deps.identity.userExists(ctx, body.assigneeId);
      if (!exists) throw errors.validationFailed([{ field: "assigneeId", reason: "not_found" }]);
    }
    if (body.requesterId) {
      const exists = await deps.identity.userExists(ctx, body.requesterId);
      if (!exists) throw errors.validationFailed([{ field: "requesterId", reason: "not_found" }]);
    }

    // 親子は同一チーム: 親を指定して作る子タスクは、親と同じチームでなければならない（親から
    // 作る導線はチームを親に固定する。整合はサーバでも担保）。null=未割当同士は一致。親が存在
    // しないときは比較対象がないので素通し（既存の後方互換）。
    const parentTaskId = body.parentTaskId ?? null;
    if (parentTaskId) {
      const parent = await deps.repo.getById(parentTaskId);
      if (parent) {
        const childTeam = body.teamId ?? null;
        const parentTeam = parent.teamId ?? null;
        if (childTeam !== parentTeam) throw taskErrors.parentChildTeamMismatch(parentTeam, childTeam);
      }
    }

    const now = nowIso();
    const id = newId("task");
    const actorId = actorIdOf(principal);
    const created = await deps.repo.insert({
      id,
      eventId,
      title: body.title!,
      description: body.description ?? null,
      status: "todo",
      priority: body.priority ?? "medium",
      assigneeId: body.assigneeId ?? null,
      assigneeTeamId: body.assigneeTeamId ?? null,
      teamId: body.teamId ?? null,
      parentId: body.parentTaskId ?? null,
      wbs: body.wbs ?? null,
      startAt: body.startAt ?? null,
      dueAt: body.dueAt ?? null,
      origin: (isServiceRole(principal) ? body.origin : undefined) ?? "internal",
      createdBy: actorId,
      // 依頼者 (#881): omitted ⇒ the creator (今までの「依頼者 = 作成者」), null ⇒ none.
      requesterId: body.requesterId !== undefined ? body.requesterId : actorId,
      now,
    });

    const evt = eventId ? { eventId } : {};
    const specs: EventSpec[] = [{ name: "task.created", payload: { taskId: id, ...evt } }];
    if (created.assigneeId || created.assigneeTeamId) {
      specs.push({
        name: "task.assigned",
        payload: {
          taskId: id,
          ...evt,
          assigneeId: created.assigneeId,
          ...(created.assigneeTeamId ? { assigneeTeamId: created.assigneeTeamId } : {}),
        },
      });
    }
    await emit(deps.events, { requestId: ctx.requestId, actorId }, specs);

    return c.json(created, 201);
  };
  app.post("/tasks", createTask);
  app.post("/tasks/calendar-events", createTask);

  // ---- GET /tasks/:id ----
  app.get("/tasks/:id", async (c) => {
    const id = c.req.param("id");
    const found = await deps.repo.getById(id);
    if (!found) throw taskErrors.notFound(id);
    return c.json(found);
  });

  // ---- PATCH /tasks/:id (partial update; optimistic lock) ----
  const updateTask = async (c: Context) => {
    const ctx = ctxOf(c);
    const principal = principalOf(c);
    const id = taskIdParam(c);
    const body = await readJson<Partial<task.UpdateTaskRequest>>(c);

    if (typeof body.version !== "number") {
      throw errors.validationFailed([{ field: "version", reason: "required" }]);
    }
    const fe: FieldError[] = [];
    if (body.title !== undefined) checkTitle(body.title, fe);
    if (body.description !== undefined && body.description !== null && typeof body.description !== "string") {
      fe.push({ field: "description", reason: "invalid_type" });
    }
    checkPriority(body.priority, fe);
    checkStatusValue(body.status, fe);
    checkIso(body.startAt, "startAt", fe);
    checkIso(body.dueAt, "dueAt", fe);
    if (body.assigneeId !== undefined && body.assigneeId !== null && typeof body.assigneeId !== "string") {
      fe.push({ field: "assigneeId", reason: "invalid_type" });
    }
    checkOptString(body.assigneeTeamId, "assigneeTeamId", fe);
    if (body.assigneeId && body.assigneeTeamId) {
      fe.push({ field: "assigneeTeamId", reason: "assignee_conflict", message: "assigneeId and assigneeTeamId are exclusive" });
    }
    checkOptString(body.requesterId, "requesterId", fe);
    checkOptString(body.teamId, "teamId", fe);
    checkOptString(body.parentTaskId, "parentTaskId", fe);
    checkOptString(body.wbs, "wbs", fe);
    assertValid(fe);

    const current = await deps.repo.getById(id);
    if (!current) throw taskErrors.notFound(id);
    await assertCanEditTask(c, current);
    if (body.version !== current.version) throw taskErrors.versionConflict();

    // #882: 担当は人 XOR チーム。片方を非 null にしたら、もう片方は空にする。
    const currentTeamAssignee = current.assigneeTeamId ?? null;
    let nextAssigneeId = body.assigneeId !== undefined ? body.assigneeId : current.assigneeId;
    let nextAssigneeTeamId = body.assigneeTeamId !== undefined ? body.assigneeTeamId : currentTeamAssignee;
    if (body.assigneeId) nextAssigneeTeamId = null;
    if (body.assigneeTeamId) nextAssigneeId = null;

    // origin=github protection (non-service principals cannot write protected fields).
    if (current.origin === "github" && !isServiceRole(principal)) {
      const violated: string[] = [];
      // handing a github task to a team would clear its (protected) person assignee.
      if (nextAssigneeId !== current.assigneeId && body.assigneeId === undefined) violated.push("assigneeId");
      if (body.title !== undefined && body.title !== current.title) violated.push("title");
      if (body.description !== undefined && body.description !== current.description) violated.push("description");
      if (body.status !== undefined && body.status !== current.status) violated.push("status");
      if (body.priority !== undefined && body.priority !== current.priority) violated.push("priority");
      if (body.assigneeId !== undefined && body.assigneeId !== current.assigneeId) violated.push("assigneeId");
      if (body.dueAt !== undefined && body.dueAt !== current.dueAt) violated.push("dueAt");
      const blocked = violated.filter((f) => PROTECTED_ORIGIN_FIELDS.includes(f));
      if (blocked.length > 0) throw taskErrors.githubOriginReadonly(blocked);
    }

    // status transition (only when it actually changes).
    const statusChanged = body.status !== undefined && body.status !== current.status;
    if (statusChanged) assertStatusTransition(current.status, body.status!);

    // assignee existence when set to a concrete user.
    const personChanged = nextAssigneeId !== current.assigneeId;
    const teamAssigneeChanged = nextAssigneeTeamId !== currentTeamAssignee;
    const assigneeChanged = personChanged || teamAssigneeChanged;
    if (personChanged && body.assigneeId) {
      const exists = await deps.identity.userExists(ctx, body.assigneeId);
      if (!exists) throw errors.validationFailed([{ field: "assigneeId", reason: "not_found" }]);
    }
    const requesterChanged = body.requesterId !== undefined && body.requesterId !== (current.requesterId ?? null);
    if (requesterChanged && body.requesterId) {
      const exists = await deps.identity.userExists(ctx, body.requesterId);
      if (!exists) throw errors.validationFailed([{ field: "requesterId", reason: "not_found" }]);
    }

    // 親子は同一チーム (整合をサーバでも担保)。teamId か parentTaskId が変わるとき、このタスクと
    // その親・子のチームが食い違わないか検証する。null=未割当同士は一致。フロントは子作成時に
    // チームを親に固定し・子タスクのチーム欄をロックするが、直接APIや将来のクライアントに備えた門番。
    if (body.teamId !== undefined || body.parentTaskId !== undefined) {
      const nextTeam = (body.teamId !== undefined ? body.teamId : current.teamId) ?? null;
      const nextParentId = (body.parentTaskId !== undefined ? body.parentTaskId : current.parentTaskId) ?? null;
      // 親側: 付け替え先/現在の親と同一チームでなければならない。
      if (nextParentId) {
        const parent = await deps.repo.getById(nextParentId);
        if (parent && (parent.teamId ?? null) !== nextTeam) {
          throw taskErrors.parentChildTeamMismatch(parent.teamId ?? null, nextTeam);
        }
      }
      // 子側: このタスクの team 変更で子が別チームになるのを拒否（親のチーム変更で親子が食い違うのを防ぐ）。
      if (body.teamId !== undefined) {
        const childTeams = await deps.repo.liveChildrenTeams(id);
        const mismatch = childTeams.find((ct) => ct !== nextTeam);
        if (mismatch !== undefined) throw taskErrors.parentChildTeamMismatch(nextTeam, mismatch ?? null);
      }
    }

    // build patch (only provided keys).
    const patch: {
      title?: string;
      description?: string | null;
      status?: task.TaskStatus;
      priority?: task.TaskPriority;
      assigneeId?: common.UserId | null;
      assigneeTeamId?: common.TeamId | null;
      requesterId?: common.UserId | null;
      teamId?: common.TeamId | null;
      parentId?: common.TaskId | null;
      wbs?: string | null;
      startAt?: common.ISODateTime | null;
      dueAt?: common.ISODateTime | null;
    } = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.description !== undefined) patch.description = body.description;
    if (body.status !== undefined) patch.status = body.status;
    if (body.priority !== undefined) patch.priority = body.priority;
    if (personChanged || body.assigneeId !== undefined) patch.assigneeId = nextAssigneeId;
    if (teamAssigneeChanged || body.assigneeTeamId !== undefined) patch.assigneeTeamId = nextAssigneeTeamId;
    if (body.requesterId !== undefined) patch.requesterId = body.requesterId;
    if (body.teamId !== undefined) patch.teamId = body.teamId;
    if (body.parentTaskId !== undefined) patch.parentId = body.parentTaskId;
    if (body.wbs !== undefined) patch.wbs = body.wbs;
    if (body.startAt !== undefined) patch.startAt = body.startAt;
    if (body.dueAt !== undefined) patch.dueAt = body.dueAt;

    if (Object.keys(patch).length === 0) return c.json(current); // version-only no-op
    // 担当は必須: 更新後に人もチームも空になる書き込みは拒否。担当なしの既存タスクは、
    // 担当を選ぶ (同じ PATCH に assigneeId / assigneeTeamId を入れる) まで編集できない。
    if (!nextAssigneeId && !nextAssigneeTeamId) throw errors.validationFailed([ASSIGNEE_REQUIRED]);

    const now = nowIso();
    const ok = await deps.repo.update(id, patch, body.version, now);
    if (!ok) throw taskErrors.versionConflict();
    const updated = await deps.repo.getById(id);
    if (!updated) throw taskErrors.notFound(id);

    // events (a single PATCH can raise several).
    const actorId = actorIdOf(principal);
    const evt = current.eventId ? { eventId: current.eventId } : {};
    const specs: EventSpec[] = [];
    const changed: string[] = [];
    for (const f of ["title", "description", "priority", "requesterId", "startAt", "dueAt"] as const) {
      if (patch[f] !== undefined && current[f] !== updated[f]) changed.push(f);
    }
    if (changed.length > 0) {
      specs.push({ name: "task.updated", payload: { taskId: id, ...evt, changed } });
    }
    if (statusChanged) {
      specs.push({
        name: "task.status_changed",
        payload: { taskId: id, ...evt, previousStatus: current.status, status: updated.status },
      });
    }
    if (assigneeChanged) {
      specs.push({
        name: "task.assigned",
        payload: {
          taskId: id,
          ...evt,
          assigneeId: updated.assigneeId,
          ...(updated.assigneeTeamId ? { assigneeTeamId: updated.assigneeTeamId } : {}),
        },
      });
    }
    await emit(deps.events, { requestId: ctx.requestId, actorId }, specs);

    return c.json(updated);
  };
  app.patch("/tasks/:id", updateTask);
  app.patch("/tasks/calendar-events/:id", updateTask);

  // ---- DELETE /tasks/:id (soft delete = archive) ----
  const archiveTask = async (c: Context) => {
    const ctx = ctxOf(c);
    const principal = principalOf(c);
    const id = taskIdParam(c);

    const current = await deps.repo.getById(id);
    if (!current) throw taskErrors.notFound(id);
    await assertCanEditTask(c, current);

    const now = nowIso();
    const ok = await deps.repo.archive(id, now);
    if (!ok) throw taskErrors.notFound(id);

    const actorId = actorIdOf(principal);
    const evt = current.eventId ? { eventId: current.eventId } : {};
    await emit(deps.events, { requestId: ctx.requestId, actorId }, [
      { name: "task.archived", payload: { taskId: id, ...evt } },
    ]);
    await deps.audit.record(
      auditRecord("task.task.archived", actorId, config.orgId, ctx.requestId, id, { eventId: current.eventId ?? null }),
    );

    const archived = await deps.repo.getById(id, true);
    return c.json(archived ?? { ok: true });
  };
  app.delete("/tasks/:id", archiveTask);
  app.delete("/tasks/calendar-events/:id", archiveTask);

  // ---- GET /tasks/:id/attachments (list a task's file/url attachments) ----
  app.get("/tasks/:id/attachments", async (c) => {
    const id = c.req.param("id");
    const found = await deps.repo.getById(id);
    if (!found) throw taskErrors.notFound(id);
    const items = await deps.repo.listAttachments(id);
    const res: task.ListTaskAttachmentsResponse = { items };
    return c.json(res);
  });

  // ---- POST /tasks/:id/attachments (attach a file's meta or an external URL) ----
  // The file BLOB lives in file-meta/R2 (uploaded by the client via POST /files);
  // here we persist only the task↔attachment index + display meta. `url` is the
  // file-meta download path (kind=file) or the external URL (kind=url).
  app.post("/tasks/:id/attachments", async (c) => {
    const principal = principalOf(c);
    const id = c.req.param("id");
    const found = await deps.repo.getById(id);
    if (!found) throw taskErrors.notFound(id);
    await assertCanEditTask(c, found);

    const body = await readJson<Partial<task.CreateTaskAttachmentRequest>>(c);
    const fe: FieldError[] = [];
    if (body.kind !== "file" && body.kind !== "url") fe.push({ field: "kind", reason: "invalid_type" });
    if (typeof body.name !== "string" || body.name.trim().length === 0 || body.name.length > 300) {
      fe.push({ field: "name", reason: "required" });
    }
    if (typeof body.url !== "string" || body.url.length === 0) fe.push({ field: "url", reason: "required" });
    else if (body.kind === "url" && !/^https?:\/\//i.test(body.url)) fe.push({ field: "url", reason: "invalid_url" });
    if (body.fileId !== undefined && typeof body.fileId !== "string") fe.push({ field: "fileId", reason: "invalid_type" });
    if (body.mimeType !== undefined && typeof body.mimeType !== "string") fe.push({ field: "mimeType", reason: "invalid_type" });
    if (body.sizeBytes !== undefined && (typeof body.sizeBytes !== "number" || body.sizeBytes < 0)) {
      fe.push({ field: "sizeBytes", reason: "invalid_type" });
    }
    assertValid(fe);

    const now = nowIso();
    const actorId = actorIdOf(principal);
    const created = await deps.repo.addAttachment({
      id: newId("tatt"),
      taskId: id,
      kind: body.kind!,
      name: body.name!.trim(),
      url: body.url!,
      fileId: body.fileId ?? null,
      mimeType: body.mimeType ?? null,
      sizeBytes: body.sizeBytes ?? null,
      createdBy: actorId,
      now,
    });
    return c.json(created, 201);
  });

  // ---- DELETE /tasks/:id/attachments/:attachmentId (soft-remove) ----
  app.delete("/tasks/:id/attachments/:attachmentId", async (c) => {
    const id = c.req.param("id");
    const attachmentId = c.req.param("attachmentId");
    const found = await deps.repo.getById(id);
    if (!found) throw taskErrors.notFound(id);
    await assertCanEditTask(c, found);
    const ok = await deps.repo.archiveAttachment(id, attachmentId, nowIso());
    if (!ok) throw taskErrors.notFound(attachmentId);
    return c.json({ ok: true });
  });

  // ---- PUT /tasks/:id/dependencies (full replace; cycle-checked) ----
  app.put("/tasks/:id/dependencies", async (c) => {
    const ctx = ctxOf(c);
    const principal = principalOf(c);
    const id = c.req.param("id");
    const body = await readJson<Partial<task.ReplaceDependenciesRequest>>(c);

    if (typeof body.version !== "number") {
      throw errors.validationFailed([{ field: "version", reason: "required" }]);
    }
    if (!Array.isArray(body.dependsOnIds) || body.dependsOnIds.some((x) => typeof x !== "string")) {
      throw errors.validationFailed([{ field: "dependsOnIds", reason: "invalid_type" }]);
    }
    const dependsOnIds = [...new Set(body.dependsOnIds)];
    if (dependsOnIds.includes(id)) {
      throw errors.validationFailed([{ field: "dependsOnIds", reason: "self_dependency" }]);
    }

    const current = await deps.repo.getById(id);
    if (!current) throw taskErrors.notFound(id);
    await assertCanEditTask(c, current);
    if (body.version !== current.version) throw taskErrors.versionConflict();

    // Single-engine dependency validation via @dub/gantt-calc. taskIds = the live
    // tasks of this bucket (existence + same-bucket + non-archived in one set): any
    // dependsOnId outside it surfaces as unknownTaskIds (4xx). The bucket is the task's
    // event, or the unlinked bucket (event_id IS NULL) when the task has no event. The
    // graph is the bucket's edges with this task's swapped for the requested ones (409
    // on cycle).
    const bucket = current.eventId ?? null;
    const bucketTasks = await deps.repo.listLiveTasksByEvent(bucket);
    const liveIds = bucketTasks.map((t) => t.id);
    const liveSet = new Set(liveIds);

    // Team gate (ADR-0007): a dependency (arrow) may only join tasks of the SAME team.
    // `team_id === null` counts as its own "no team" bucket, so two teamless tasks may
    // still depend (back-compat); a one-sided null is a mismatch. Cross-team links go
    // through the 送る・受け取る request/approval flow instead — never a dependency arrow.
    // We only flag candidates that exist in this bucket; unknown ids fall through to the
    // gantt-calc `unknownTaskIds` check below (so they surface as unknown_task_ref).
    const teamOf = new Map(bucketTasks.map((t) => [t.id, t.teamId ?? null]));
    const currentTeam = current.teamId ?? null;
    const crossTeamIds = dependsOnIds.filter(
      (dep) => liveSet.has(dep) && teamOf.get(dep) !== currentTeam,
    );
    if (crossTeamIds.length > 0) {
      throw errors.validationFailed(
        crossTeamIds.map((dep) => ({
          field: "dependsOnIds",
          reason: task.DEPENDENCY_REJECT_REASONS.crossTeamNotAllowed,
          message: `cross-team dependency not allowed: ${dep}`,
        })),
      );
    }

    const dependencies: task.TaskDependency[] = (await deps.repo.listDependenciesByEvent(bucket))
      .filter((e) => e.taskId !== id && liveSet.has(e.taskId) && liveSet.has(e.dependsOnId))
      .concat(dependsOnIds.map((dep) => ({ taskId: id, dependsOnId: dep })));
    const verdict = validateDependencies({ taskIds: liveIds, dependencies });
    if (verdict.unknownTaskIds.length > 0) {
      throw errors.validationFailed(
        verdict.unknownTaskIds.map((dep) => ({
          field: "dependsOnIds",
          reason: "unknown_task_ref",
          message: `unknown, cross-event, or archived task: ${dep}`,
        })),
      );
    }
    if (verdict.cycles.length > 0) throw taskErrors.dependencyCycle({ cycles: verdict.cycles });

    const now = nowIso();
    const result = await deps.repo.replaceDependencies(id, dependsOnIds, body.version, now);
    if (!result.ok) throw taskErrors.versionConflict();

    const actorId = actorIdOf(principal);
    const evt = current.eventId ? { eventId: current.eventId } : {};
    await emit(deps.events, { requestId: ctx.requestId, actorId }, [
      {
        name: "task.dependency_changed",
        payload: { taskId: id, ...evt, added: result.added, removed: result.removed },
      },
    ]);
    await deps.audit.record(
      auditRecord("task.dependency.replaced", actorId, config.orgId, ctx.requestId, id, {
        eventId: current.eventId ?? null,
        added: result.added,
        removed: result.removed,
      }),
    );

    return c.json({ taskId: id, dependsOnIds });
  });

  return app;
}
