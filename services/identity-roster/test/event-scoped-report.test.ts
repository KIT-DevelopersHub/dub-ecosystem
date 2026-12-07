// An event-scoped assignment is REPORTED (eventPermissions, for the event screens) but never
// counted as an org-wide permission: not in `permissions`, not for `evaluate` on an unscoped or
// other-event question, not in notification audiences or shared-mail peers. Runs on both repos.
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { createDbClient } from "@dub/db";
import type { identity } from "@dub/types";
import { IdentityService } from "../src/service";
import { MemIdentityRepo } from "../src/repo/mem-repo";
import { D1IdentityRepo } from "../src/repo/d1-repo";
import type { IdentityRepo } from "../src/repo/types";
import { makeOutboxD1 } from "./outbox-d1";
import { FakeAudit, FakeRevoker } from "./harness";

const ORG = "org_devhub";
const TS = "2026-11-22T00:00:00.000Z";

function d1Repo(): { repo: IdentityRepo; queries: string[] } {
  const { d1, raw } = makeOutboxD1();
  raw.exec(readFileSync(new URL("../../../infra/d1/migrations/identity/0001_init.sql", import.meta.url), "utf8"));
  raw.exec("ALTER TABLE identity_users ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
  raw.exec("ALTER TABLE identity_users ADD COLUMN furigana TEXT");
  raw.exec(`INSERT INTO identity_orgs (id, name, created_at) VALUES ('${ORG}', 'DevHub', '${TS}')`);
  const queries: string[] = [];
  const prepare = d1.prepare.bind(d1);
  (d1 as { prepare: typeof d1.prepare }).prepare = (sql: string) => {
    queries.push(sql);
    return prepare(sql);
  };
  return { repo: new D1IdentityRepo(createDbClient(d1, { namespace: "identity" })), queries };
}


async function seed(repo: IdentityRepo) {
  const role = (id: string, perms: identity.PermissionKey[]) =>
    repo.createRole({ id, orgId: ORG, name: id, isSystem: false, permissions: perms, createdAt: TS, updatedAt: TS });
  const user = (id: string) =>
    repo.createUser({ id, orgId: ORG, email: `${id}@x.jp`, displayName: id, furigana: null, githubLogin: null, avatarUrl: null, status: "active", source: "manual", createdAt: TS, updatedAt: TS });
  let n = 0;
  const assign = (userId: string, roleId: string, rt: string | null = null, ri: string | null = null) =>
    repo.createAssignment({ id: `ra_${++n}`, userId, roleId, orgId: ORG, resourceType: rt, resourceId: ri, grantedBy: "u_a", grantedAt: TS });

  await role("r_view", ["app:events:view", "event:read"]);
  await role("r_edit", ["app:events:view", "app:events:edit", "event:read", "event:write", "event:admin", "notif:receive_admin", "mail:read_role_shared", "identity:read"]);
  await user("u_a");
  await user("u_x"); // org-wide view + edit on ev_1 only
  await user("u_both"); // edit org-wide AND on ev_2
  await user("u_none");
  await user("u_peer"); // org-wide holder of r_edit
  await assign("u_x", "r_view");
  await assign("u_x", "r_edit", "event", "ev_1");
  await assign("u_both", "r_edit");
  await assign("u_both", "r_edit", "event", "ev_2");
  await assign("u_peer", "r_edit");
}

function svcOver(repo: IdentityRepo) {
  let n = 0;
  return new IdentityService({ repo, audit: new FakeAudit(), revoker: new FakeRevoker(), now: () => TS, newId: (p: string) => `${p}_${++n}`, defaultOrgId: ORG } as never);
}

for (const [name, make] of [["mem", () => ({ repo: new MemIdentityRepo() as IdentityRepo })], ["d1", d1Repo]] as const) {
  describe(`event-scoped assignment is reported, not counted org-wide (${name} repo)`, () => {
    it("permissions stays org-wide only; the event-only keys appear under eventPermissions for that event", async () => {
      const { repo } = make();
      await seed(repo);
      const res = await svcOver(repo).effectivePermissions("u_x", ORG);
      expect([...res.permissions].sort()).toEqual(["app:events:view", "event:read"]);
      // Only the reported keys, only those not already held org-wide. event:admin is never reported.
      expect(res.eventPermissions).toEqual({ ev_1: ["app:events:edit", "event:write"] });
    });

    it("no event-only assignment => the field is absent (a double holder and a bare member look unchanged)", async () => {
      const { repo } = make();
      await seed(repo);
      const svc = svcOver(repo);
      const both = await svc.effectivePermissions("u_both", ORG);
      expect("eventPermissions" in both).toBe(false);
      expect((await svc.effectivePermissions("u_none", ORG)).permissions).toEqual([]);
      expect("eventPermissions" in (await svc.effectivePermissions("u_none", ORG))).toBe(false);
    });

    it("evaluate: scoped key is true only on that event, false unscoped and on another event", async () => {
      const { repo } = make();
      await seed(repo);
      const svc = svcOver(repo);
      expect(await svc.can("u_x", ORG, { permission: "event:write", resourceType: "event", resourceId: "ev_1" })).toBe(true);
      expect(await svc.can("u_x", ORG, { permission: "event:write", resourceType: "event", resourceId: "ev_9" })).toBe(false);
      expect(await svc.can("u_x", ORG, { permission: "event:write" })).toBe(false);
    });

    it("does not reach notification audiences or shared-mail peers", async () => {
      const { repo } = make();
      await seed(repo);
      const svc = svcOver(repo);
      expect((await svc.permissionHolders(ORG, "notif:receive_admin")).userIds).not.toContain("u_x");
      expect((await svc.rolePeers("u_peer", ORG, "mail:read_role_shared")).userIds).not.toContain("u_x");
      expect((await svc.rolePeers("u_x", ORG, "mail:read_role_shared")).userIds).toEqual([]);
    });
  });
}
