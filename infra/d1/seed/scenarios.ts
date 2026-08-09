// Demo data seed. Idempotent (INSERT OR REPLACE; audit uses INSERT OR IGNORE).
// prod guard = database_name match ("dub-core" => refuse). Cleanup removes only
// rows this handle inserted.
import type { D1Database } from "@cloudflare/workers-types";
import { DubError } from "@dub/errors";
import { newId, nowIso } from "@dub/db";
import { SEED, SYSTEM_ROLE_PERMISSIONS } from "./fixtures";

export type TestUserKey = "admin" | "organizer" | "member" | "outsider";
export type SeedScenarioName = "minimal" | "conference-demo" | "rbac-matrix";

export interface SeedScenarioOptions {
  isolate?: boolean; // true => runId-suffixed ids (preview parallel); false (default) => fixed ids
  databaseName?: string; // prod guard: "dub-core" => throw SEED_ENV_FORBIDDEN
}
export interface SeedHandle {
  runId: string;
  scenario: SeedScenarioName;
  inserted: number;
  cleanup(): Promise<void>;
}

export type SeedErrorCode = "SEED_ENV_FORBIDDEN" | "SEED_FIXTURE_CONFLICT";

const PROD_DB_NAME = "dub-core";

interface Stmt {
  sql: string;
  binds: unknown[];
}

class SeedBuilder {
  readonly inserts: Stmt[] = [];
  readonly deletes: Stmt[] = [];
  constructor(
    private readonly runId: string,
    private readonly isolate: boolean,
    private readonly now: string,
  ) {}

  /** isolate: suffix ids so parallel preview runs don't collide. */
  id(base: string): string {
    return this.isolate ? `${base}_${this.runId}` : base;
  }

  add(table: string, cols: string[], values: unknown[], pk: string[], ignore = false): void {
    const verb = ignore ? "INSERT OR IGNORE" : "INSERT OR REPLACE";
    const placeholders = cols.map(() => "?").join(", ");
    this.inserts.push({ sql: `${verb} INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`, binds: values });
    const where = pk.map((c) => `${c} = ?`).join(" AND ");
    const pkValues = pk.map((c) => values[cols.indexOf(c)]);
    this.deletes.push({ sql: `DELETE FROM ${table} WHERE ${where}`, binds: pkValues });
  }
}

function buildScenario(name: SeedScenarioName, b: SeedBuilder, now: string): void {
  const wantOutsider = name === "rbac-matrix";

  // orgs
  b.add("identity_orgs", ["id", "slug", "name", "created_at"], [b.id(SEED.orgs.primary.id), SEED.orgs.primary.slug, SEED.orgs.primary.name, now], ["id"]);
  if (wantOutsider) {
    b.add("identity_orgs", ["id", "slug", "name", "created_at"], [b.id(SEED.orgs.outsider.id), SEED.orgs.outsider.slug, SEED.orgs.outsider.name, now], ["id"]);
  }

  // system roles + permissions (reference data)
  for (const key of SEED.roleKeys) {
    const roleId = b.id(SEED.roleIds[key]);
    b.add("identity_roles", ["id", "org_id", "role_key", "name", "is_system", "created_at", "updated_at"], [roleId, b.id(SEED.orgs.primary.id), key, key, 1, now, now], ["id"]);
    for (const perm of SYSTEM_ROLE_PERMISSIONS[key]) {
      b.add("identity_role_permissions", ["role_id", "permission_key"], [roleId, perm], ["role_id", "permission_key"]);
    }
  }

  // users + membership + role assignment
  const userKeys: TestUserKey[] = wantOutsider ? ["admin", "organizer", "member", "outsider"] : ["admin", "organizer", "member"];
  for (const uk of userKeys) {
    const u = SEED.users[uk];
    const orgBase = u.org === "outsider" ? SEED.orgs.outsider.id : SEED.orgs.primary.id;
    const orgId = b.id(orgBase);
    const userId = b.id(u.id);
    b.add(
      "identity_users",
      ["id", "org_id", "email", "google_sub", "github_login", "display_name", "avatar_url", "status", "created_at", "updated_at"],
      [userId, orgId, u.email, u.googleSub, null, u.displayName, null, "active", now, now],
      ["id"],
    );
    b.add("identity_org_members", ["org_id", "user_id", "joined_at"], [orgId, userId, now], ["org_id", "user_id"]);
    // outsider gets member role in its own org; but seed only creates roles in primary org.
    if (u.org !== "outsider") {
      const roleId = b.id(SEED.roleIds[u.role as "admin" | "organizer" | "member"]);
      b.add(
        "identity_role_assignments",
        ["id", "user_id", "role_id", "org_id", "resource_type", "resource_id", "granted_by", "granted_at"],
        [b.id(`ra_${u.id.slice(5)}`), userId, roleId, orgId, null, null, b.id(SEED.users.admin.id), now],
        ["id"],
      );
    }
  }

  if (name === "minimal") return;

  // event + actions
  b.add(
    "event_events",
    ["id", "org_id", "title", "description", "phase", "starts_at", "ends_at", "version", "archived_at", "created_at", "updated_at"],
    [b.id(SEED.event.id), b.id(SEED.orgs.primary.id), SEED.event.title, "Annual regional IT conference", "planning", null, null, 1, null, now, now],
    ["id"],
  );
  let sort = 1024;
  for (const a of [SEED.actions.venue, SEED.actions.sponsor]) {
    b.add(
      "event_actions",
      ["id", "event_id", "kind", "title", "sort_order", "version", "archived_at", "created_at", "updated_at"],
      [b.id(a.id), b.id(SEED.event.id), a.kind, `${a.kind} coordination`, sort, 1, null, now, now],
      ["id"],
    );
    sort += 1024;
  }

  // tasks + one dependency
  const rootId = b.id(SEED.tasks.root.id);
  const blockedId = b.id(SEED.tasks.blocked.id);
  b.add(
    "task_tasks",
    ["id", "event_id", "title", "description", "status", "priority", "assignee_id", "due_at", "origin", "version", "archived_at", "created_at", "updated_at"],
    [rootId, b.id(SEED.event.id), SEED.tasks.root.title, null, "in_progress", "high", b.id(SEED.users.organizer.id), null, "internal", 1, null, now, now],
    ["id"],
  );
  b.add(
    "task_tasks",
    ["id", "event_id", "title", "description", "status", "priority", "assignee_id", "due_at", "origin", "version", "archived_at", "created_at", "updated_at"],
    [blockedId, b.id(SEED.event.id), SEED.tasks.blocked.title, null, "blocked", "medium", b.id(SEED.users.member.id), null, "internal", 1, null, now, now],
    ["id"],
  );
  b.add("task_dependencies", ["task_id", "depends_on_id", "created_at"], [blockedId, rootId, now], ["task_id", "depends_on_id"]);

  // notif inbox (2 unread, 1 read)
  for (let i = 0; i < 3; i++) {
    const nid = b.id(`notif_seed${i}${SEED.event.id.slice(6, 14)}`);
    b.add("notif_notifications", ["id", "type", "title", "body", "created_at", "updated_at"], [nid, "task.assigned", "You have a task", "See the board", now, now], ["id"]);
    b.add("notif_inbox", ["id", "user_id", "notification_id", "read_at", "created_at", "updated_at"], [b.id(`inbox_seed${i}`), b.id(SEED.users.member.id), nid, i === 0 ? now : null, now, now], ["id"]);
  }

  // file_meta link
  const fileId = b.id("file_01SEED0000000000000000DECK");
  b.add("file_meta_files", ["id", "name", "size_bytes", "owner_id", "visibility", "archived_at", "created_at", "updated_at"], [fileId, "deck.pdf", 1024, b.id(SEED.users.admin.id), "org", null, now, now], ["id"]);
  b.add("file_meta_links", ["file_id", "target_type", "target_id", "created_at"], [fileId, "event", b.id(SEED.event.id), now], ["file_id", "target_type", "target_id"]);

  // audit sample (INSERT OR IGNORE — append-only)
  b.add("audit_logs", ["id", "actor_id", "action", "target_type", "target_id", "details_json", "request_id", "created_at"], [b.id("audit_01SEED000000000000000ROLE"), b.id(SEED.users.admin.id), "identity.role.assigned", "user", b.id(SEED.users.organizer.id), null, null, now], ["id"], true);
}

export async function seedScenario(
  db: D1Database,
  name: SeedScenarioName,
  opts: SeedScenarioOptions = {},
): Promise<SeedHandle> {
  if (opts.databaseName === PROD_DB_NAME) {
    throw new DubError("SEED_ENV_FORBIDDEN", `seed refused: database "${PROD_DB_NAME}" is production`, { status: 403 });
  }
  const isolate = opts.isolate ?? false;
  const runId = isolate ? newId("seed").slice(5) : "fixed";
  const now = nowIso();
  const b = new SeedBuilder(runId, isolate, now);
  buildScenario(name, b, now);

  for (const stmt of b.inserts) {
    await db.prepare(stmt.sql).bind(...stmt.binds).run();
  }
  const fixtureHash = `${name}:${b.inserts.length}`;
  await db
    .prepare("INSERT OR REPLACE INTO seed_runs (id, dataset, run_id, fixture_hash, applied_at) VALUES (?, ?, ?, ?, ?)")
    .bind(newId("seedrun"), name, runId, fixtureHash, now)
    .run();

  const deletes = [...b.deletes].reverse();
  return {
    runId,
    scenario: name,
    inserted: b.inserts.length,
    async cleanup() {
      for (const stmt of deletes) {
        await db.prepare(stmt.sql).bind(...stmt.binds).run();
      }
    },
  };
}
