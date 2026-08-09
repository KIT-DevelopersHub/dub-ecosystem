// identity-roster data access (identity_* namespace). D1-backed via @dub/db DbClient.
// The interface is what handlers depend on; tests inject an in-memory implementation.
import type { DbClient } from "@dub/db";
import { newId, nowIso } from "@dub/db";
import type { identity, common } from "@dub/types";

export interface StoredAssignment {
  id: string;
  userId: string;
  roleId: string;
  orgId: string;
  resourceType: string | null;
  resourceId: string | null;
  grantedBy: string;
  grantedAt: string;
}

export interface IdentityRepo {
  getOrg(id: string): Promise<identity.Org | null>;
  listOrgs(limit: number, cursor?: string): Promise<{ items: identity.Org[]; nextCursor: string | null }>;

  getUser(id: string): Promise<identity.IdentityUser | null>;
  getUserByEmail(email: string): Promise<identity.IdentityUser | null>;
  listUsers(q: { ids?: string[]; limit: number; cursor?: string }): Promise<{ items: identity.IdentityUser[]; nextCursor: string | null }>;
  createUser(u: identity.IdentityUser): Promise<void>;
  updateUser(id: string, patch: Partial<Pick<identity.IdentityUser, "displayName" | "status" | "githubLogin">>, updatedAt: string): Promise<identity.IdentityUser | null>;

  isMember(orgId: string, userId: string): Promise<boolean>;
  addMember(orgId: string, userId: string, joinedAt: string): Promise<void>;

  getRole(id: string): Promise<identity.Role | null>;
  getRoleByKey(orgId: string, key: string): Promise<identity.Role | null>;
  listRoles(orgId: string, limit: number, cursor?: string): Promise<{ items: identity.Role[]; nextCursor: string | null }>;
  createRole(role: identity.Role, key: string): Promise<void>;
  updateRole(id: string, patch: { name?: string; permissions?: identity.PermissionKey[] }, updatedAt: string): Promise<identity.Role | null>;
  deleteRole(id: string): Promise<void>;

  listAssignments(userId: string, orgId: string): Promise<StoredAssignment[]>;
  getAssignment(id: string): Promise<StoredAssignment | null>;
  createAssignment(a: StoredAssignment): Promise<void>;
  deleteAssignment(id: string): Promise<void>;
  roleIdsOfUser(userId: string, orgId: string): Promise<string[]>;
  countAdmins(orgId: string): Promise<number>; // holders of identity:admin (org-wide)
}

interface UserRow {
  id: string; org_id: string; email: string; google_sub: string | null; github_login: string | null;
  display_name: string; avatar_url: string | null; status: string; created_at: string; updated_at: string;
}
interface OrgRow { id: string; slug: string; name: string; created_at: string }
interface RoleRow { id: string; org_id: string; role_key: string; name: string; is_system: number; created_at: string; updated_at: string }

export function createD1IdentityRepo(db: DbClient): IdentityRepo {
  const toOrg = (r: OrgRow): identity.Org => ({ id: r.id, name: r.name, createdAt: r.created_at });

  const permsOfRole = async (roleId: string): Promise<identity.PermissionKey[]> => {
    const rows = await db.all<{ permission_key: string }>("SELECT permission_key FROM identity_role_permissions WHERE role_id = ?", roleId);
    return rows.map((r) => r.permission_key as identity.PermissionKey);
  };

  const toRole = async (r: RoleRow): Promise<identity.Role> => ({
    id: r.id, orgId: r.org_id, name: r.name, isSystem: r.is_system === 1, permissions: await permsOfRole(r.id),
  });

  const toUser = async (r: UserRow): Promise<identity.IdentityUser> => ({
    id: r.id, orgId: r.org_id, displayName: r.display_name, email: r.email,
    githubLogin: r.github_login, avatarUrl: r.avatar_url, status: r.status as identity.UserStatus,
    roleIds: await roleIdsOf(r.id, r.org_id), createdAt: r.created_at, updatedAt: r.updated_at,
  });

  const roleIdsOf = async (userId: string, orgId: string): Promise<string[]> => {
    const rows = await db.all<{ role_id: string }>(
      "SELECT DISTINCT role_id FROM identity_role_assignments WHERE user_id = ? AND org_id = ?",
      userId, orgId,
    );
    return rows.map((r) => r.role_id);
  };

  return {
    async getOrg(id) {
      const r = await db.first<OrgRow>("SELECT * FROM identity_orgs WHERE id = ?", id);
      return r ? toOrg(r) : null;
    },
    async listOrgs(limit) {
      const rows = await db.all<OrgRow>("SELECT * FROM identity_orgs ORDER BY id LIMIT ?", limit + 1);
      const items = rows.slice(0, limit).map(toOrg);
      return { items, nextCursor: rows.length > limit ? (rows[limit]?.id ?? null) : null };
    },
    async getUser(id) {
      const r = await db.first<UserRow>("SELECT * FROM identity_users WHERE id = ?", id);
      return r ? toUser(r) : null;
    },
    async getUserByEmail(email) {
      const r = await db.first<UserRow>("SELECT * FROM identity_users WHERE email = ?", email);
      return r ? toUser(r) : null;
    },
    async listUsers(q) {
      if (q.ids && q.ids.length > 0) {
        const placeholders = q.ids.map(() => "?").join(",");
        const rows = await db.all<UserRow>(`SELECT * FROM identity_users WHERE id IN (${placeholders}) ORDER BY id`, ...q.ids);
        return { items: await Promise.all(rows.map(toUser)), nextCursor: null };
      }
      const cursorClause = q.cursor ? "WHERE id > ?" : "";
      const binds: unknown[] = q.cursor ? [q.cursor, q.limit + 1] : [q.limit + 1];
      const rows = await db.all<UserRow>(`SELECT * FROM identity_users ${cursorClause} ORDER BY id LIMIT ?`, ...binds);
      const items = await Promise.all(rows.slice(0, q.limit).map(toUser));
      return { items, nextCursor: rows.length > q.limit ? (rows[q.limit]?.id ?? null) : null };
    },
    async createUser(u) {
      await db.run(
        "INSERT INTO identity_users (id, org_id, email, google_sub, github_login, display_name, avatar_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        u.id, u.orgId, u.email, null, u.githubLogin, u.displayName, u.avatarUrl, u.status, u.createdAt, u.updatedAt,
      );
    },
    async updateUser(id, patch, updatedAt) {
      const cur = await db.first<UserRow>("SELECT * FROM identity_users WHERE id = ?", id);
      if (!cur) return null;
      const displayName = patch.displayName ?? cur.display_name;
      const status = patch.status ?? cur.status;
      const githubLogin = patch.githubLogin === undefined ? cur.github_login : patch.githubLogin;
      await db.run("UPDATE identity_users SET display_name = ?, status = ?, github_login = ?, updated_at = ? WHERE id = ?", displayName, status, githubLogin, updatedAt, id);
      return this.getUser(id);
    },
    async isMember(orgId, userId) {
      const r = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM identity_org_members WHERE org_id = ? AND user_id = ?", orgId, userId);
      return (r?.n ?? 0) > 0;
    },
    async addMember(orgId, userId, joinedAt) {
      await db.run("INSERT OR IGNORE INTO identity_org_members (org_id, user_id, joined_at) VALUES (?, ?, ?)", orgId, userId, joinedAt);
    },
    async getRole(id) {
      const r = await db.first<RoleRow>("SELECT * FROM identity_roles WHERE id = ?", id);
      return r ? toRole(r) : null;
    },
    async getRoleByKey(orgId, key) {
      const r = await db.first<RoleRow>("SELECT * FROM identity_roles WHERE org_id = ? AND role_key = ?", orgId, key);
      return r ? toRole(r) : null;
    },
    async listRoles(orgId, limit) {
      const rows = await db.all<RoleRow>("SELECT * FROM identity_roles WHERE org_id = ? ORDER BY id LIMIT ?", orgId, limit + 1);
      const items = await Promise.all(rows.slice(0, limit).map(toRole));
      return { items, nextCursor: rows.length > limit ? (rows[limit]?.id ?? null) : null };
    },
    async createRole(role, key) {
      await db.run("INSERT INTO identity_roles (id, org_id, role_key, name, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", role.id, role.orgId, key, role.name, role.isSystem ? 1 : 0, nowIso(), nowIso());
      for (const p of role.permissions) await db.run("INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES (?, ?)", role.id, p);
    },
    async updateRole(id, patch, updatedAt) {
      const cur = await db.first<RoleRow>("SELECT * FROM identity_roles WHERE id = ?", id);
      if (!cur) return null;
      if (patch.name !== undefined) await db.run("UPDATE identity_roles SET name = ?, updated_at = ? WHERE id = ?", patch.name, updatedAt, id);
      else await db.run("UPDATE identity_roles SET updated_at = ? WHERE id = ?", updatedAt, id);
      if (patch.permissions) {
        await db.run("DELETE FROM identity_role_permissions WHERE role_id = ?", id);
        for (const p of patch.permissions) await db.run("INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES (?, ?)", id, p);
      }
      return this.getRole(id);
    },
    async deleteRole(id) {
      await db.run("DELETE FROM identity_role_permissions WHERE role_id = ?", id);
      await db.run("DELETE FROM identity_role_assignments WHERE role_id = ?", id);
      await db.run("DELETE FROM identity_roles WHERE id = ?", id);
    },
    async listAssignments(userId, orgId) {
      return db.all<StoredAssignment>(
        "SELECT id, user_id AS userId, role_id AS roleId, org_id AS orgId, resource_type AS resourceType, resource_id AS resourceId, granted_by AS grantedBy, granted_at AS grantedAt FROM identity_role_assignments WHERE user_id = ? AND org_id = ?",
        userId, orgId,
      );
    },
    async getAssignment(id) {
      return db.first<StoredAssignment>(
        "SELECT id, user_id AS userId, role_id AS roleId, org_id AS orgId, resource_type AS resourceType, resource_id AS resourceId, granted_by AS grantedBy, granted_at AS grantedAt FROM identity_role_assignments WHERE id = ?",
        id,
      );
    },
    async createAssignment(a) {
      await db.run("INSERT INTO identity_role_assignments (id, user_id, role_id, org_id, resource_type, resource_id, granted_by, granted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", a.id, a.userId, a.roleId, a.orgId, a.resourceType, a.resourceId, a.grantedBy, a.grantedAt);
    },
    async deleteAssignment(id) {
      await db.run("DELETE FROM identity_role_assignments WHERE id = ?", id);
    },
    roleIdsOfUser: roleIdsOf,
    async countAdmins(orgId) {
      const rows = await db.all<{ user_id: string }>(
        "SELECT DISTINCT ra.user_id FROM identity_role_assignments ra JOIN identity_role_permissions rp ON rp.role_id = ra.role_id WHERE ra.org_id = ? AND ra.resource_type IS NULL AND rp.permission_key = ?",
        orgId, "identity:admin",
      );
      return rows.length;
    },
  };
}

export { newId, nowIso };
export type { common };
