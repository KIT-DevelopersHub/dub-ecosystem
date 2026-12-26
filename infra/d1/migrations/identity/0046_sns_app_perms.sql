-- namespace: identity | owner: identity-roster (#3)
-- SNS投稿アプリ (sns-service・インスタのストーリー) のカタログキー 3 本:
--   app:sns:view / app:sns:edit / sns:post (外に出す鍵。広報にだけ付ける)。
-- 未公開アプリなので、既定では role_sys_admin にだけ付与する (super-admin 不変条件 role_sys_admin ⊇ PERMISSION_CATALOG)。
-- 広報への付与は ロール管理 で選ぶ（ここでは広げない）。Forward-only + idempotent。
-- 自動適用されない（deploy.yml の migration は no-op）。staging に流す前に松本さんへ一言。

INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES
  ('role_sys_admin','app:sns:view'),('role_sys_admin','app:sns:edit'),('role_sys_admin','sns:post');
