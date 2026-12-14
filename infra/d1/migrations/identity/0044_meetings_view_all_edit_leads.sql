-- namespace: identity | owner: identity-roster (#3)
-- 全体定例 (カレンダー > ミーティング と 定例 Meeting アプリ) の権限:
--   見る   = 全メンバー (role_sys_member): app:teirei:view / app:calendar:view / calendar:meetings_view
--   編集   = 統括チーム・role_sys_organizer (organizer)・役職 Org・役職 Lead だけ: app:teirei:edit(+view) / app:calendar:edit(+view) /
--            calendar:meetings_edit(+view)
-- チーム・役職のロールは名簿の同期が作る決定的な id (role_auto_position_<position>) と
-- 名前 ("チーム: <チーム名>") を持つ。環境ごとに在るかどうかが違うので、固定の id を VALUES に書かず
-- identity_roles から選んで付ける (ロールが無い環境では何も起きない)。Forward-only + idempotent (INSERT OR IGNORE)。
-- 外すとき: DELETE FROM identity_role_permissions WHERE role_id IN (...) AND permission_key IN ('app:teirei:edit', ...)
INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES
  ('role_sys_member','app:teirei:view'),
  ('role_sys_member','app:calendar:view'),
  ('role_sys_member','calendar:meetings_view');

INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key)
SELECT r.id, k.permission_key
  FROM identity_roles r
  CROSS JOIN (
    SELECT column1 AS permission_key FROM (VALUES
      ('app:teirei:view'),
      ('app:teirei:edit'),
      ('app:calendar:view'),
      ('app:calendar:edit'),
      ('calendar:meetings_view'),
      ('calendar:meetings_edit')
    )
  ) k
 WHERE r.id IN ('role_sys_organizer', 'role_auto_position_organizer', 'role_auto_position_leader')
    OR r.name LIKE 'チーム: 統括%';
