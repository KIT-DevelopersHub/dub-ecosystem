import { describe, it, expect } from "vitest";
import type { identity } from "@dub/types";
import { togglePermission, buildRoleUpdate, lockedKeysForRole } from "../src/lib/permissionMatrix";



describe("permissionMatrix — selection", () => {
  it("toggles a single key on and off, returning a sorted set", () => {
    const added = togglePermission([], "event:read");
    expect(added).toEqual(["event:read"]);
    expect(togglePermission(added, "event:read")).toEqual([]);
  });

  it("locks identity:admin + the 管理 app access keys only on the built-in admin role", () => {
    expect(lockedKeysForRole({ name: "admin", isSystem: true })).toEqual([
      "identity:admin",
      "app:admin:view",
      "app:admin:edit",
    ]);
    expect(lockedKeysForRole({ name: "member", isSystem: true })).toEqual([]);
    expect(lockedKeysForRole({ name: "admin", isSystem: false })).toEqual([]);
  });
});

describe("permissionMatrix — buildRoleUpdate (diff only)", () => {
  const original = { name: "organizer", permissions: ["event:read", "event:write"] as identity.PermissionKey[] };

  it("returns null when nothing changed (set equality, order-insensitive)", () => {
    expect(buildRoleUpdate(original, { name: "organizer", permissions: ["event:write", "event:read"] })).toBeNull();
  });

  it("carries only the changed permissions field", () => {
    const patch = buildRoleUpdate(original, { name: "organizer", permissions: ["event:read"] });
    expect(patch).toEqual({ permissions: ["event:read"] });
    expect(patch).not.toHaveProperty("name");
  });

  it("carries only the changed name field", () => {
    const patch = buildRoleUpdate(original, { name: "lead", permissions: ["event:read", "event:write"] });
    expect(patch).toEqual({ name: "lead" });
    expect(patch).not.toHaveProperty("permissions");
  });

  it("carries both when both change", () => {
    const patch = buildRoleUpdate(original, { name: "lead", permissions: ["event:admin"] });
    expect(patch).toEqual({ name: "lead", permissions: ["event:admin"] });
  });
});
