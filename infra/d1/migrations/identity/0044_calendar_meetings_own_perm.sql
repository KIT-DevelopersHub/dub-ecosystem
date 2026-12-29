-- namespace: identity | owner: identity-roster (#3)
-- カレンダー > ミーティング: member が「自分のミーティング」を作れるようにする (T-411 PR-1)。
-- 新しいカタログキー 1 本:
--   calendar:meetings_own  (メンバー個人だけを招待するミーティングを作り、自分が作ったものだけ変更・削除する。
--                           全体・ロールへの招待や他人のミーティングの変更は meetings_edit のまま)
-- 「予定」(app:calendar:edit + calendar:schedule_edit) の鍵は member に付けない。画面と API は
-- 閲覧 (app:calendar:view) + meetings_view / meetings_own だけで動く。
-- 付与:
--   * role_sys_admin: super-admin 不変条件 (role_sys_admin ⊇ PERMISSION_CATALOG)。
--   * role_sys_member: app:calendar:view + calendar:meetings_view + calendar:meetings_own。
--   * meetings_edit を持つロール全部: edit ⇒ own (policy.normalizeAppAccessKeys と同じ向き)。
-- Forward-only + idempotent via INSERT OR IGNORE (0003-0043 convention)。

INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES
  ('role_sys_admin','calendar:meetings_own'),
  ('role_sys_member','app:calendar:view'),
  ('role_sys_member','calendar:meetings_view'),
  ('role_sys_member','calendar:meetings_own');

INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key)
  SELECT role_id, 'calendar:meetings_own' FROM identity_role_permissions
  WHERE permission_key = 'calendar:meetings_edit';
