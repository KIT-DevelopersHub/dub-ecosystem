// identity-roster Hono app (#3). RBAC master + /authz/check. Deps are injected so
// the app is testable with an in-memory repo.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { DubError, CommonErrorCodes, dubErrorHandler } from "@dub/errors";
import { dubContext, DUB_HEADERS, INTERNAL_MARKER } from "@dub/http";
import { newId, nowIso } from "@dub/db";
import { common, identity, CONTRACT_VERSION, type auditLog } from "@dub/types";
import type { IdentityRepo } from "./repo";
import { checkPermission, effectivePermissions } from "./authz";

export interface IdentityDeps {
  repo: IdentityRepo;
  audit?: (input: auditLog.AuditRecordInput) => Promise<void>;
}

interface Vars {
  userId: string;
}
interface AssignRoleBody {
  roleId: string;
  resourceType?: string;
  resourceId?: string;
}
export interface ProvisionResult {
  status: "existing" | "provisioned" | "rejected";
  user: identity.IdentityUser | null;
}
export interface EffectivePermissions {
  userId: string;
  orgId: string;
  permissions: identity.PermissionKey[];
}

const ORG = common.DUB_DEFAULT_ORG_ID;
const CATALOG_KEYS = new Set<string>(identity.PERMISSION_CATALOG.map((e) => e.key));

function parseLimit(raw: string | undefined): number {
  const n = raw ? Number(raw) : 50;
  if (!Number.isFinite(n) || n < 1) return 50;
  return Math.min(200, Math.trunc(n));
}

export function createApp(deps: IdentityDeps) {
  const app = new Hono<{ Variables: Vars }>();
  const { repo } = deps;
  const sink = deps.audit ?? (async () => {});

  const emitAudit = (
    c: Context,
    action: string,
    actorId: string | null,
    resourceType: string | null,
    resourceId: string | null,
    details: Record<string, unknown> | null,
  ): Promise<void> =>
    sink({ action, actorId, orgId: ORG, result: "success", resourceType, resourceId, details, requestId: c.req.header(DUB_HEADERS.requestId) ?? "", occurredAt: nowIso() });

  app.onError(dubErrorHandler({ service: "identity-roster" }));
  app.use("*", dubContext({ allowGenerate: true }));

  const requireAuth: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
    const userId = c.req.header(DUB_HEADERS.userId);
    if (!userId) throw new DubError("AUTH_INVALID_TOKEN", "x-dub-user-id absent", { status: 401 });
    c.set("userId", userId);
    await next();
  };

  const requireInternal: MiddlewareHandler = async (c, next) => {
    if (c.req.header(DUB_HEADERS.internal) !== INTERNAL_MARKER) throw new DubError(CommonErrorCodes.FORBIDDEN, "internal-only endpoint", { status: 403 });
    await next();
  };

  const requirePerm =
    (permission: identity.PermissionKey): MiddlewareHandler<{ Variables: Vars }> =>
    async (c, next) => {
      if (!(await checkPermission(repo, c.get("userId"), ORG, { permission }))) {
        throw new DubError(CommonErrorCodes.FORBIDDEN, `permission denied: ${permission}`, { status: 403 });
      }
      await next();
    };

  app.get("/internal/health", (c) => {
    c.header("x-dub-contract-version", CONTRACT_VERSION);
    return c.json({ status: "ok", contractVersion: CONTRACT_VERSION });
  });

  app.get("/orgs", requireAuth, requirePerm("identity:read"), async (c) => {
    const page = await repo.listOrgs(parseLimit(c.req.query("limit")), c.req.query("cursor"));
    return c.json<common.Paginated<identity.Org>>(page);
  });

  app.get("/users", requireAuth, requirePerm("identity:read"), async (c) => {
    const idsRaw = c.req.query("ids");
    const ids = idsRaw ? idsRaw.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
    if (ids && ids.length > 50) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "ids batch max 50", { status: 400, details: [{ field: "ids", reason: "too_long" }] });
    const cursor = c.req.query("cursor");
    const page = await repo.listUsers({ limit: parseLimit(c.req.query("limit")), ...(ids ? { ids } : {}), ...(cursor ? { cursor } : {}) });
    return c.json<common.Paginated<identity.IdentityUser>>(page);
  });

  app.get("/users/:id", requireAuth, async (c) => {
    const id = c.req.param("id");
    if (id !== c.get("userId") && !(await checkPermission(repo, c.get("userId"), ORG, { permission: "identity:read" }))) {
      throw new DubError(CommonErrorCodes.FORBIDDEN, "permission denied: identity:read", { status: 403 });
    }
    const user = await repo.getUser(id);
    if (!user) throw new DubError(CommonErrorCodes.NOT_FOUND, `user not found: ${id}`, { status: 404 });
    const detail: identity.IdentityUserDetail = { ...user, permissions: await effectivePermissions(repo, id, ORG) };
    return c.json(detail);
  });

  app.post("/users/invite", requireAuth, requirePerm("identity:admin"), async (c) => {
    const body = await c.req.json<identity.InviteUserRequest>();
    if (!body?.email) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "email required", { status: 400, details: [{ field: "email", reason: "required" }] });
    if (await repo.getUserByEmail(body.email)) throw new DubError(CommonErrorCodes.CONFLICT, `already invited: ${body.email}`, { status: 409 });
    const now = nowIso();
    const user: identity.IdentityUser = {
      id: newId("user"), orgId: ORG, displayName: body.displayName ?? body.email, email: body.email,
      githubLogin: null, avatarUrl: null, status: "invited", roleIds: body.roleIds ?? [], createdAt: now, updatedAt: now,
    };
    await repo.createUser(user);
    await repo.addMember(ORG, user.id, now);
    for (const roleId of body.roleIds ?? []) {
      await repo.createAssignment({ id: newId("ra"), userId: user.id, roleId, orgId: ORG, resourceType: null, resourceId: null, grantedBy: c.get("userId"), grantedAt: now });
    }
    await emitAudit(c, "identity.user.invited", c.get("userId"), "user", user.id, null);
    return c.json(user, 201);
  });

  app.post("/users/provision", requireInternal, async (c) => {
    const body = await c.req.json<identity.ProvisionUserRequest>();
    const existing = body?.email ? await repo.getUserByEmail(body.email) : null;
    if (!existing) return c.json<ProvisionResult>({ status: "rejected", user: null });
    if (existing.status === "invited") {
      const patch: { status: identity.UserStatus; githubLogin?: string } = { status: "active", ...(body.githubLogin ? { githubLogin: body.githubLogin } : {}) };
      const activated = await repo.updateUser(existing.id, patch, nowIso());
      await emitAudit(c, "identity.user.provisioned", null, "user", existing.id, null);
      return c.json<ProvisionResult>({ status: "provisioned", user: activated });
    }
    return c.json<ProvisionResult>({ status: "existing", user: existing });
  });

  app.patch("/users/:id", requireAuth, requirePerm("identity:admin"), async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{ displayName?: string; status?: identity.UserStatus; githubLogin?: string | null }>();
    const updated = await repo.updateUser(id, body, nowIso());
    if (!updated) throw new DubError(CommonErrorCodes.NOT_FOUND, `user not found: ${id}`, { status: 404 });
    await emitAudit(c, "identity.user.updated", c.get("userId"), "user", id, null);
    return c.json(updated);
  });

  app.get("/roles", requireAuth, requirePerm("identity:read"), async (c) => {
    const page = await repo.listRoles(ORG, parseLimit(c.req.query("limit")), c.req.query("cursor"));
    return c.json<common.Paginated<identity.Role>>(page);
  });

  app.post("/roles", requireAuth, requirePerm("identity:admin"), async (c) => {
    const body = await c.req.json<{ key: string; name: string; permissions: identity.PermissionKey[] }>();
    if (!body?.key || !body?.name) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "key and name required", { status: 400 });
    for (const p of body.permissions ?? []) if (!CATALOG_KEYS.has(p)) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, `unknown permission: ${p}`, { status: 400 });
    if (await repo.getRoleByKey(ORG, body.key)) throw new DubError(CommonErrorCodes.CONFLICT, `role key exists: ${body.key}`, { status: 409 });
    const role: identity.Role = { id: newId("role"), orgId: ORG, name: body.name, permissions: body.permissions ?? [], isSystem: false };
    await repo.createRole(role, body.key);
    return c.json(role, 201);
  });

  app.patch("/roles/:id", requireAuth, requirePerm("identity:admin"), async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{ name?: string; permissions?: identity.PermissionKey[] }>();
    for (const p of body.permissions ?? []) if (!CATALOG_KEYS.has(p)) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, `unknown permission: ${p}`, { status: 400 });
    const updated = await repo.updateRole(id, body, nowIso());
    if (!updated) throw new DubError(CommonErrorCodes.NOT_FOUND, `role not found: ${id}`, { status: 404 });
    await emitAudit(c, "identity.permission.change", c.get("userId"), "role", id, null);
    return c.json(updated);
  });

  app.delete("/roles/:id", requireAuth, requirePerm("identity:admin"), async (c) => {
    const id = c.req.param("id");
    const role = await repo.getRole(id);
    if (!role) throw new DubError(CommonErrorCodes.NOT_FOUND, `role not found: ${id}`, { status: 404 });
    if (role.isSystem) throw new DubError(CommonErrorCodes.CONFLICT, "system role is not deletable", { status: 409 });
    await repo.deleteRole(id);
    return c.body(null, 204);
  });

  app.post("/users/:id/roles", requireAuth, requirePerm("identity:admin"), async (c) => {
    const userId = c.req.param("id");
    const body = await c.req.json<AssignRoleBody>();
    if (!body?.roleId) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "roleId required", { status: 400 });
    if (!(await repo.getRole(body.roleId))) throw new DubError(CommonErrorCodes.NOT_FOUND, "role not found", { status: 404 });
    const resourceType = body.resourceType ?? null;
    const resourceId = body.resourceId ?? null;
    if ((await repo.listAssignments(userId, ORG)).some((a) => a.roleId === body.roleId && a.resourceType === resourceType && a.resourceId === resourceId)) {
      throw new DubError(CommonErrorCodes.CONFLICT, "assignment already exists", { status: 409 });
    }
    const a = { id: newId("ra"), userId, roleId: body.roleId, orgId: ORG, resourceType, resourceId, grantedBy: c.get("userId"), grantedAt: nowIso() };
    await repo.createAssignment(a);
    await emitAudit(c, "identity.role.assigned", c.get("userId"), "user", userId, { roleId: body.roleId });
    return c.json(a, 201);
  });

  app.delete("/users/:id/roles/:assignmentId", requireAuth, requirePerm("identity:admin"), async (c) => {
    const userId = c.req.param("id");
    const assignmentId = c.req.param("assignmentId");
    const a = await repo.getAssignment(assignmentId);
    if (!a || a.userId !== userId) throw new DubError(CommonErrorCodes.NOT_FOUND, "assignment not found", { status: 404 });
    const role = await repo.getRole(a.roleId);
    if (a.resourceType === null && role?.permissions.includes("identity:admin") && (await repo.countAdmins(ORG)) <= 1) {
      throw new DubError(CommonErrorCodes.CONFLICT, "cannot remove the last identity:admin holder", { status: 409 });
    }
    await repo.deleteAssignment(assignmentId);
    await emitAudit(c, "identity.role.revoked", c.get("userId"), "user", userId, { assignmentId });
    return c.body(null, 204);
  });

  app.post("/authz/check", requireInternal, async (c) => {
    const body = await c.req.json<identity.AuthzCheckRequest>();
    if (!body?.checks || body.checks.length === 0 || body.checks.length > 20) {
      throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "checks must be 1..20", { status: 400, details: [{ field: "checks", reason: body?.checks?.length ? "too_long" : "required" }] });
    }
    const evaluatedAt = nowIso();
    const decisions: identity.AuthzDecision[] = [];
    for (const q of body.checks) {
      const allowed = CATALOG_KEYS.has(q.permission) ? await checkPermission(repo, body.subjectUserId, body.orgId, q) : false;
      decisions.push({ allowed, evaluatedAt, ttlSeconds: 60 });
    }
    return c.json<identity.AuthzCheckResponse>({ decisions });
  });

  app.get("/permissions/catalog", requireAuth, requirePerm("identity:read"), (c) => {
    return c.json([...identity.PERMISSION_CATALOG]);
  });

  app.get("/internal/users/:id/permissions", requireInternal, async (c) => {
    const id = c.req.param("id");
    return c.json<EffectivePermissions>({ userId: id, orgId: ORG, permissions: await effectivePermissions(repo, id, ORG) });
  });

  return app;
}
