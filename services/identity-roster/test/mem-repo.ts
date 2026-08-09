// In-memory IdentityRepo for unit tests (mirrors createD1IdentityRepo semantics).
import type { identity } from "@dub/types";
import type { IdentityRepo, StoredAssignment } from "../src/repo";

export function createMemoryIdentityRepo(): IdentityRepo & {
  _users: Map<string, identity.IdentityUser>;
  _roles: Map<string, identity.Role>;
  _assignments: Map<string, StoredAssignment>;
  _members: Set<string>;
} {
  const orgs = new Map<string, identity.Org>();
  const users = new Map<string, identity.IdentityUser>();
  const roles = new Map<string, identity.Role>();
  const roleKeys = new Map<string, string>(); // roleId -> key
  const assignments = new Map<string, StoredAssignment>();
  const members = new Set<string>(); // `${orgId}|${userId}`

  const page = <T extends { id: string }>(all: T[], limit: number, cursor?: string) => {
    const sorted = [...all].sort((a, b) => (a.id < b.id ? -1 : 1));
    const start = cursor ? sorted.findIndex((x) => x.id > cursor) : 0;
    const slice = start < 0 ? [] : sorted.slice(start, start + limit + 1);
    const items = slice.slice(0, limit);
    return { items, nextCursor: slice.length > limit ? (slice[limit]?.id ?? null) : null };
  };

  const repo: IdentityRepo = {
    async getOrg(id) { return orgs.get(id) ?? null; },
    async listOrgs(limit, cursor) { return page([...orgs.values()], limit, cursor); },
    async getUser(id) { return users.get(id) ?? null; },
    async getUserByEmail(email) { return [...users.values()].find((u) => u.email === email) ?? null; },
    async listUsers(q) {
      if (q.ids) return { items: q.ids.map((id) => users.get(id)).filter((u): u is identity.IdentityUser => !!u), nextCursor: null };
      return page([...users.values()], q.limit, q.cursor);
    },
    async createUser(u) { users.set(u.id, { ...u }); },
    async updateUser(id, patch, updatedAt) {
      const u = users.get(id);
      if (!u) return null;
      const next = { ...u, ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}), ...(patch.status !== undefined ? { status: patch.status } : {}), ...(patch.githubLogin !== undefined ? { githubLogin: patch.githubLogin } : {}), updatedAt };
      users.set(id, next);
      return next;
    },
    async isMember(orgId, userId) { return members.has(`${orgId}|${userId}`); },
    async addMember(orgId, userId) { members.add(`${orgId}|${userId}`); },
    async getRole(id) { return roles.get(id) ?? null; },
    async getRoleByKey(orgId, key) { return [...roles.values()].find((r) => r.orgId === orgId && roleKeys.get(r.id) === key) ?? null; },
    async listRoles(orgId, limit, cursor) { return page([...roles.values()].filter((r) => r.orgId === orgId), limit, cursor); },
    async createRole(role, key) { roles.set(role.id, { ...role }); roleKeys.set(role.id, key); },
    async updateRole(id, patch, _updatedAt) {
      const r = roles.get(id);
      if (!r) return null;
      const next = { ...r, ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.permissions ? { permissions: patch.permissions } : {}) };
      roles.set(id, next);
      return next;
    },
    async deleteRole(id) { roles.delete(id); for (const [k, a] of assignments) if (a.roleId === id) assignments.delete(k); },
    async listAssignments(userId, orgId) { return [...assignments.values()].filter((a) => a.userId === userId && a.orgId === orgId); },
    async getAssignment(id) { return assignments.get(id) ?? null; },
    async createAssignment(a) { assignments.set(a.id, { ...a }); },
    async deleteAssignment(id) { assignments.delete(id); },
    async roleIdsOfUser(userId, orgId) { return [...new Set([...assignments.values()].filter((a) => a.userId === userId && a.orgId === orgId).map((a) => a.roleId))]; },
    async countAdmins(orgId) {
      const holders = new Set<string>();
      for (const a of assignments.values()) {
        if (a.orgId !== orgId || a.resourceType !== null) continue;
        const r = roles.get(a.roleId);
        if (r?.permissions.includes("identity:admin")) holders.add(a.userId);
      }
      return holders.size;
    },
  };

  // expose maps + org preseed
  orgs.set("org_devhub", { id: "org_devhub", name: "DevelopersHub", createdAt: "2026-01-01T00:00:00Z" });
  return Object.assign(repo, { _users: users, _roles: roles, _assignments: assignments, _members: members });
}
