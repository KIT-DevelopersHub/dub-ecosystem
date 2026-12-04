-- namespace: identity | owner: identity-roster (#3)
-- Additive grant: give the system `admin` role the `drive:read` / `drive:write`
-- permissions. The 0002 seed shipped with the admin bundle drifted below the frozen
-- catalog (missing drive:*), so admins hit "権限がありません" opening Drive共有管理.
-- Forward-only and idempotent via INSERT OR IGNORE; never edits the frozen 0002 seed
-- (no ledger drift). Only admin gets it here; maintainer already had drive:* in 0002,
-- and organizer/member stay without it (scope minimal). The info@ / admin@ accounts
-- inherit it through their admin role assignment.
INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES
  ('role_sys_admin','drive:read'),('role_sys_admin','drive:write');
