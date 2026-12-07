// The edit controls follow the event: a key held on event X shows them on X and nowhere else.
import { describe, it, expect } from "vitest";
import type { gateway } from "@dub/types";
import { derivePermissions } from "../src/lib/permissions";

const base = {
  user: { id: "usr_x", displayName: "X", avatarUrl: null },
  orgId: "org_devhub",
  sessionExpiresAt: Date.now() + 60_000,
};
const onlyX: gateway.MeResponse = {
  ...base,
  permissions: ["app:events:view", "event:read"],
  eventPermissions: { ev_x: ["app:events:edit", "event:write"] },
};

describe("derivePermissions with an event-scoped grant", () => {
  it("write on the granted event, not on another", () => {
    expect(derivePermissions(onlyX, false, "ev_x").write).toBe(true);
    expect(derivePermissions(onlyX, false, "ev_y").write).toBe(false);
    expect(derivePermissions(onlyX, false).write).toBe(false);
  });
  it("never grants admin, and read stays what it was", () => {
    expect(derivePermissions(onlyX, false, "ev_x").admin).toBe(false);
    expect(derivePermissions(onlyX, false, "ev_y").read).toBe(true);
  });
  it("write needs the edit tier too (org-wide or on the event)", () => {
    const noTier: gateway.MeResponse = { ...base, permissions: ["app:events:view", "event:read"], eventPermissions: { ev_x: ["event:write"] } };
    expect(derivePermissions(noTier, false, "ev_x").write).toBe(false);
    const orgTier: gateway.MeResponse = { ...base, permissions: ["app:events:edit", "event:read"], eventPermissions: { ev_x: ["event:write"] } };
    expect(derivePermissions(orgTier, false, "ev_x").write).toBe(true);
  });
  it("fail-closed while loading, and org-wide holders are unchanged", () => {
    expect(derivePermissions(onlyX, true, "ev_x").write).toBe(false);
    expect(derivePermissions(null, false, "ev_x").write).toBe(false);
    const all: gateway.MeResponse = { ...base, permissions: ["event:read", "event:write", "event:admin"] };
    expect(derivePermissions(all, false, "ev_any")).toEqual({ read: true, write: true, admin: true });
  });
});
