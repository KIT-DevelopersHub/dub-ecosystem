import { describe, it, expect } from "vitest";
import type { common, identity } from "@dub/types";
import { makeHarness, asUser, internal, jsonBody, ORG_ID } from "./harness";

describe("users listing & detail", () => {
  it("lists users (paginated shape)", async () => {
    const h = await makeHarness();
    const res = await h.app.request("/identity/users", asUser(h.adminId));
    expect(res.status).toBe(200);
    const body = (await res.json()) as common.Paginated<identity.IdentityUser>;
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThanOrEqual(2);
  });

  it("supports an ids batch lookup", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users?ids=${h.memberId}`, asUser(h.adminId));
    const body = (await res.json()) as common.Paginated<identity.IdentityUser>;
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.id).toBe(h.memberId);
  });

  it("rejects an ids batch over 50 with VALIDATION_FAILED", async () => {
    const h = await makeHarness();
    const ids = Array.from({ length: 51 }, (_, i) => `user_${i}`).join(",");
    const res = await h.app.request(`/identity/users?ids=${ids}`, asUser(h.adminId));
    expect(res.status).toBe(400);
  });

  it("filters users by role (?role=)", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users?role=${h.adminRoleId}`, asUser(h.adminId));
    const body = (await res.json()) as common.Paginated<identity.IdentityUser>;
    expect(body.items.map((u) => u.id)).toEqual([h.adminId]); // only the admin holds admin role
  });

  it("also accepts the FE7 roleKey spelling as the role filter", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users?roleKey=${h.memberRoleId}`, asUser(h.adminId));
    const body = (await res.json()) as common.Paginated<identity.IdentityUser>;
    expect(body.items.map((u) => u.id)).toEqual([h.memberId]);
  });

  it("filters users by free-text q over displayName/email", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users?q=member@`, asUser(h.adminId));
    const body = (await res.json()) as common.Paginated<identity.IdentityUser>;
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.id).toBe(h.memberId);
  });

  it("allows a user to read their own detail without identity:read", async () => {
    const h = await makeHarness();
    // strip member's permissions by making them a bare user with no roles
    await h.repo.createUser({ id: "user_bare", orgId: ORG_ID, email: "bare@devhub.jp", displayName: "Bare", githubLogin: null, avatarUrl: null, status: "active", source: "manual", createdAt: "t", updatedAt: "t" });
    const self = await h.app.request("/identity/users/user_bare", asUser("user_bare"));
    expect(self.status).toBe(200);
    // but cannot read someone else without identity:read
    const other = await h.app.request(`/identity/users/${h.adminId}`, asUser("user_bare"));
    expect(other.status).toBe(403);
  });
});

describe("identity master (GET /users/:id, internal)", () => {
  it("returns the IdentityUser master for the gateway /me composition", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/users/${h.memberId}`, internal());
    expect(res.status).toBe(200);
    const body = (await res.json()) as identity.IdentityUser;
    expect(body.id).toBe(h.memberId);
    expect(body.orgId).toBe(ORG_ID);
    expect(body.displayName).toBe("Member");
    expect(body.email).toBe("member@devhub.jp");
    expect(Array.isArray(body.roleIds)).toBe(true);
  });

  it("requires x-dub-internal (403 without it)", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/users/${h.memberId}`, { headers: { "x-dub-request-id": "r" } });
    expect(res.status).toBe(403);
  });

  it("returns 404 for an unknown user", async () => {
    const h = await makeHarness();
    const res = await h.app.request("/users/ghost", internal());
    expect(res.status).toBe(404);
  });
});

// Internal S2S role → members expansion (notification-service feedback fan-out).
describe("role members (GET /internal/users, internal)", () => {
  it("expands a role into its members with x-dub-internal only (no identity:read)", async () => {
    const h = await makeHarness();
    // Exactly how notification-service calls it: internal marker + roleKey spelling,
    // acting as a submitter that has NO identity:read permission.
    const res = await h.app.request(
      `/internal/users?roleKey=${h.adminRoleId}`,
      { headers: { "x-dub-internal": "1", "x-dub-user-id": h.memberId, "x-dub-request-id": "req_test" } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as common.Paginated<identity.IdentityUser>;
    expect(body.items.map((u) => u.id)).toEqual([h.adminId]); // only the admin holds the admin role
  });

  it("also accepts the ?role= spelling", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/internal/users?role=${h.memberRoleId}`, internal());
    expect(res.status).toBe(200);
    const body = (await res.json()) as common.Paginated<identity.IdentityUser>;
    expect(body.items.map((u) => u.id)).toEqual([h.memberId]);
  });

  it("requires x-dub-internal (403 without it)", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/internal/users?role=${h.adminRoleId}`, { headers: { "x-dub-request-id": "r" } });
    expect(res.status).toBe(403);
  });
});

describe("update user (PATCH /identity/users/:id)", () => {
  it("updates display name and github login", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users/${h.memberId}`, jsonBody(asUser(h.adminId), "PATCH", { displayName: "Renamed", githubLogin: "octocat" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as identity.IdentityUser;
    expect(body.displayName).toBe("Renamed");
    expect(body.githubLogin).toBe("octocat");
  });

  it("disabling a user synchronously revokes their sessions", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users/${h.memberId}`, jsonBody(asUser(h.adminId), "PATCH", { status: "disabled" }));
    expect(res.status).toBe(200);
    expect(h.revoker.calls).toContain(h.memberId);
  });

  it("fail-close: revoke failure aborts the disable (502, status unchanged)", async () => {
    const h = await makeHarness();
    h.revoker.fail = true;
    const res = await h.app.request(`/identity/users/${h.memberId}`, jsonBody(asUser(h.adminId), "PATCH", { status: "disabled" }));
    expect(res.status).toBe(502);
    expect((await h.repo.getUser(h.memberId))!.status).toBe("active");
  });

  it("guards against disabling the last identity:admin holder (409)", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users/${h.adminId}`, jsonBody(asUser(h.adminId), "PATCH", { status: "disabled" }));
    expect(res.status).toBe(409);
    expect(h.revoker.calls).not.toContain(h.adminId); // never even attempted the revoke
  });

  it("returns 404 for an unknown user", async () => {
    const h = await makeHarness();
    const res = await h.app.request("/identity/users/ghost", jsonBody(asUser(h.adminId), "PATCH", { displayName: "x" }));
    expect(res.status).toBe(404);
  });
});

// 論理削除→物理削除: hard delete permanently removes a soft-deleted (non-active) user.
describe("hard delete user (DELETE /identity/users/:id)", () => {
  it("permanently deletes a disabled user and removes their role assignments", async () => {
    const h = await makeHarness();
    // soft-delete (利用停止) the member first, then physically purge.
    await h.repo.updateUser(h.memberId, { status: "disabled" }, "t");
    const res = await h.app.request(`/identity/users/${h.memberId}`, { ...asUser(h.adminId), method: "DELETE" });
    expect(res.status).toBe(204);
    expect(await h.repo.getUser(h.memberId)).toBeNull();
    expect(await h.repo.listAssignmentsByUser(h.memberId, ORG_ID)).toHaveLength(0);
    // audit trail records the destructive act.
    expect(h.audit.published.some((r) => r.action === "identity.user.deleted" && r.resourceId === h.memberId)).toBe(true);
  });

  it("re-points assignments the deleted user GRANTED so FK stays valid (granted_by)", async () => {
    const h = await makeHarness();
    // A disabled granter X who granted the member role to a fresh user Y.
    await h.repo.createUser({ id: "user_x", orgId: ORG_ID, email: "x@devhub.jp", displayName: "X", githubLogin: null, avatarUrl: null, status: "disabled", source: "manual", createdAt: "t", updatedAt: "t" });
    await h.repo.createUser({ id: "user_y", orgId: ORG_ID, email: "y@devhub.jp", displayName: "Y", githubLogin: null, avatarUrl: null, status: "active", source: "manual", createdAt: "t", updatedAt: "t" });
    await h.repo.createAssignment({ id: "ra_xy", userId: "user_y", roleId: h.memberRoleId, orgId: ORG_ID, resourceType: null, resourceId: null, grantedBy: "user_x", grantedAt: "t" });

    const res = await h.app.request(`/identity/users/user_x`, { ...asUser(h.adminId), method: "DELETE" });
    expect(res.status).toBe(204);
    const yAssignments = await h.repo.listAssignmentsByUser("user_y", ORG_ID);
    expect(yAssignments).toHaveLength(1);
    expect(yAssignments[0]!.grantedBy).toBe(h.adminId); // re-homed to the actor, not left dangling
  });

  it("refuses to delete an active user (must be 利用停止 first) with 409", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users/${h.memberId}`, { ...asUser(h.adminId), method: "DELETE" });
    expect(res.status).toBe(409);
    expect(await h.repo.getUser(h.memberId)).not.toBeNull(); // untouched
  });

  it("refuses to delete your own account with 409 (self-guard)", async () => {
    const h = await makeHarness();
    const res = await h.app.request(`/identity/users/${h.adminId}`, { ...asUser(h.adminId), method: "DELETE" });
    expect(res.status).toBe(409);
    expect(await h.repo.getUser(h.adminId)).not.toBeNull();
  });

  it("returns 404 for an unknown user", async () => {
    const h = await makeHarness();
    const res = await h.app.request("/identity/users/ghost", { ...asUser(h.adminId), method: "DELETE" });
    expect(res.status).toBe(404);
  });

  it("requires identity:admin (403 for a non-admin)", async () => {
    const h = await makeHarness();
    await h.repo.updateUser(h.memberId, { status: "disabled" }, "t");
    // member holds only identity:read via the member role — not identity:admin.
    const res = await h.app.request(`/identity/users/${h.memberId}`, { ...asUser(h.memberId), method: "DELETE" });
    expect(res.status).toBe(403);
  });
});
