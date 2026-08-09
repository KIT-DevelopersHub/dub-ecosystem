// RBAC decision logic (default deny). Computed from identity's own D1 — identity
// never calls /authz/check over the network to itself.
import type { identity } from "@dub/types";
import type { IdentityRepo } from "./repo";

function isOrgWide(a: { resourceType: string | null; resourceId: string | null }): boolean {
  return a.resourceType === null && a.resourceId === null;
}

export async function checkPermission(
  repo: IdentityRepo,
  subjectUserId: string,
  orgId: string,
  query: identity.AuthzQuery,
): Promise<boolean> {
  const user = await repo.getUser(subjectUserId);
  if (!user || user.status !== "active") return false;
  if (!(await repo.isMember(orgId, subjectUserId))) return false;

  const assignments = await repo.listAssignments(subjectUserId, orgId);
  for (const a of assignments) {
    const role = await repo.getRole(a.roleId);
    if (!role || !role.permissions.includes(query.permission)) continue;
    const scopeOk =
      isOrgWide(a) ||
      (query.resourceType !== undefined &&
        query.resourceId !== undefined &&
        a.resourceType === query.resourceType &&
        a.resourceId === query.resourceId);
    if (scopeOk) return true;
  }
  return false;
}

export async function effectivePermissions(
  repo: IdentityRepo,
  userId: string,
  orgId: string,
): Promise<identity.PermissionKey[]> {
  const user = await repo.getUser(userId);
  if (!user || user.status !== "active") return [];
  if (!(await repo.isMember(orgId, userId))) return [];
  const set = new Set<identity.PermissionKey>();
  for (const a of await repo.listAssignments(userId, orgId)) {
    if (!isOrgWide(a)) continue; // org-wide only (resource-scoped stays server-side)
    const role = await repo.getRole(a.roleId);
    if (role) for (const p of role.permissions) set.add(p);
  }
  return [...set];
}
