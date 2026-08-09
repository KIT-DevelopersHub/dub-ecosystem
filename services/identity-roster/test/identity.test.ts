import { describe, it, expect, beforeEach } from "vitest";
import type { identity } from "@dub/types";
import { createApp } from "../src/app";
import { createMemoryIdentityRepo } from "./mem-repo";

const ORG = "org_devhub";
const H = { req: "x-dub-request-id", user: "x-dub-user-id", internal: "x-dub-internal" };

function baseHeaders(userId?: string, internal = false): Record<string, string> {
  const h: Record<string, string> = { [H.req]: "req_test", "content-type": "application/json" };
  if (userId) h[H.user] = userId;
  if (internal) h[H.internal] = "1";
  return h;
}

function makeRepo() {
  const repo = createMemoryIdentityRepo();
  const now = "2026-01-02T00:00:00Z";
  const audit: identity.PermissionKey[] = ["identity:read", "identity:admin", "event:read"];
  repo._roles.set("role_admin", { id: "role_admin", orgId: ORG, name: "admin", isSystem: true, permissions: audit });
  repo._roles.set("role_member", { id: "role_member", orgId: ORG, name: "member", isSystem: true, permissions: ["identity:read", "event:read"] });
  repo._users.set("user_admin", { id: "user_admin", orgId: ORG, displayName: "Admin", email: "a@x.jp", githubLogin: null, avatarUrl: null, status: "active", roleIds: ["role_admin"], createdAt: now, updatedAt: now });
  repo._users.set("user_member", { id: "user_member", orgId: ORG, displayName: "Member", email: "m@x.jp", githubLogin: null, avatarUrl: null, status: "active", roleIds: ["role_member"], createdAt: now, updatedAt: now });
  repo._members.add(`${ORG}|user_admin`);
  repo._members.add(`${ORG}|user_member`);
  repo._assignments.set("ra_admin", { id: "ra_admin", userId: "user_admin", roleId: "role_admin", orgId: ORG, resourceType: null, resourceId: null, grantedBy: "user_admin", grantedAt: now });
  repo._assignments.set("ra_member", { id: "ra_member", userId: "user_member", roleId: "role_member", orgId: ORG, resourceType: null, resourceId: null, grantedBy: "user_admin", grantedAt: now });
  return repo;
}

let repo: ReturnType<typeof makeRepo>;
let app: ReturnType<typeof createApp>;
const audits: string[] = [];
beforeEach(() => {
  repo = makeRepo();
  audits.length = 0;
  app = createApp({ repo, audit: async (i) => { audits.push(i.action); } });
});

describe("authn/authz guards", () => {
  it("401 without x-dub-user-id", async () => {
    const res = await app.request("/orgs", { headers: baseHeaders() });
    expect(res.status).toBe(401);
  });
  it("member (no identity:admin) cannot POST /roles -> 403", async () => {
    const res = await app.request("/roles", { method: "POST", headers: baseHeaders("user_member"), body: JSON.stringify({ key: "x", name: "X", permissions: [] }) });
    expect(res.status).toBe(403);
  });
  it("internal-only /authz/check without x-dub-internal -> 403", async () => {
    const res = await app.request("/authz/check", { method: "POST", headers: baseHeaders("user_admin"), body: JSON.stringify({ subjectUserId: "user_admin", orgId: ORG, checks: [{ permission: "identity:read" }] }) });
    expect(res.status).toBe(403);
  });
});

describe("POST /authz/check", () => {
  it("returns index-matched decisions; default deny for uncatalogued/denied", async () => {
    const res = await app.request("/authz/check", {
      method: "POST",
      headers: baseHeaders("user_admin", true),
      body: JSON.stringify({ subjectUserId: "user_member", orgId: ORG, checks: [{ permission: "identity:read" }, { permission: "identity:admin" }] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as identity.AuthzCheckResponse;
    expect(body.decisions.map((d) => d.allowed)).toEqual([true, false]);
    expect(body.decisions[0]!.ttlSeconds).toBe(60);
  });
  it("suspended/disabled user is denied everything", async () => {
    repo._users.get("user_member")!.status = "disabled";
    const res = await app.request("/authz/check", { method: "POST", headers: baseHeaders("x", true), body: JSON.stringify({ subjectUserId: "user_member", orgId: ORG, checks: [{ permission: "identity:read" }] }) });
    expect(((await res.json()) as identity.AuthzCheckResponse).decisions[0]!.allowed).toBe(false);
  });
  it("21 checks -> 400", async () => {
    const checks = Array.from({ length: 21 }, () => ({ permission: "identity:read" }));
    const res = await app.request("/authz/check", { method: "POST", headers: baseHeaders("x", true), body: JSON.stringify({ subjectUserId: "user_admin", orgId: ORG, checks }) });
    expect(res.status).toBe(400);
  });
});

describe("invite + provision (invite-only)", () => {
  it("invite creates an invited user; re-invite conflicts", async () => {
    const res = await app.request("/users/invite", { method: "POST", headers: baseHeaders("user_admin"), body: JSON.stringify({ email: "new@x.jp", roleIds: ["role_member"] }) });
    expect(res.status).toBe(201);
    const user = (await res.json()) as identity.IdentityUser;
    expect(user.status).toBe("invited");
    expect(audits).toContain("identity.user.invited");
    const dup = await app.request("/users/invite", { method: "POST", headers: baseHeaders("user_admin"), body: JSON.stringify({ email: "new@x.jp" }) });
    expect(dup.status).toBe(409);
  });
  it("provision activates an invited user, rejects unknown email", async () => {
    await app.request("/users/invite", { method: "POST", headers: baseHeaders("user_admin"), body: JSON.stringify({ email: "inv@x.jp" }) });
    const ok = await app.request("/users/provision", { method: "POST", headers: baseHeaders(undefined, true), body: JSON.stringify({ email: "inv@x.jp", displayName: "Inv" }) });
    expect(((await ok.json()) as { status: string }).status).toBe("provisioned");
    const rej = await app.request("/users/provision", { method: "POST", headers: baseHeaders(undefined, true), body: JSON.stringify({ email: "ghost@x.jp", displayName: "G" }) });
    const body = (await rej.json()) as { status: string; user: null };
    expect(body.status).toBe("rejected");
    expect(body.user).toBeNull();
  });
});

describe("roles", () => {
  it("system role deletion -> 409", async () => {
    const res = await app.request("/roles/role_admin", { method: "DELETE", headers: baseHeaders("user_admin") });
    expect(res.status).toBe(409);
  });
  it("unknown permission key -> 400", async () => {
    const res = await app.request("/roles", { method: "POST", headers: baseHeaders("user_admin"), body: JSON.stringify({ key: "k", name: "K", permissions: ["bogus:perm"] }) });
    expect(res.status).toBe(400);
  });
});

describe("assignments + lockout guard", () => {
  it("removing the last identity:admin holder -> 409", async () => {
    const res = await app.request("/users/user_admin/roles/ra_admin", { method: "DELETE", headers: baseHeaders("user_admin") });
    expect(res.status).toBe(409);
  });
  it("duplicate org-wide assignment -> 409", async () => {
    const res = await app.request("/users/user_member/roles", { method: "POST", headers: baseHeaders("user_admin"), body: JSON.stringify({ roleId: "role_member" }) });
    expect(res.status).toBe(409);
  });
});

describe("/me aggregation surface", () => {
  it("internal effective permissions endpoint", async () => {
    const res = await app.request("/internal/users/user_member/permissions", { headers: baseHeaders(undefined, true) });
    const body = (await res.json()) as { permissions: string[] };
    expect(body.permissions.sort()).toEqual(["event:read", "identity:read"]);
  });
  it("self can read own user without identity:read", async () => {
    // demote member to no perms, still can read self
    repo._roles.get("role_member")!.permissions = [];
    const res = await app.request("/users/user_member", { headers: baseHeaders("user_member") });
    expect(res.status).toBe(200);
  });
  it("health returns contract version header", async () => {
    const res = await app.request("/internal/health");
    expect(res.headers.get("x-dub-contract-version")).toBeTruthy();
  });
});
