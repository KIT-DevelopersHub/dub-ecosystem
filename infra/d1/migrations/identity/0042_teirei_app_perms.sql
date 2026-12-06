-- namespace: identity | owner: identity-roster (#3)
-- 定例 Meeting アプリ (event-service /events/:id/teirei) のロール管理項目。
-- 新しいカタログキー 2 本: app:teirei:view / app:teirei:edit。
-- まだメンバー未公開 (fe2 releaseGate PUBLISHED_APPS 外) なので、既定では role_sys_admin にだけ
-- 付与する (super-admin 不変条件 role_sys_admin ⊇ PERMISSION_CATALOG)。Forward-only + idempotent。

INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES
  ('role_sys_admin','app:teirei:view'),('role_sys_admin','app:teirei:edit');
