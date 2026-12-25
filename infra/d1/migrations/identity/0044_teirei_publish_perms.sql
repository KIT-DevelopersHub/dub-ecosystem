-- namespace: identity | owner: identity-roster (#3)
-- 定例 Meeting (/teirei) を member に公開する (T-1232 B-87 ①・佐々木さん決め 12/25)。
-- 見る = 全員 (member)、編集 = 運営 (organizer・maintainer。admin は 0042 で付与済み)。
-- calendar:meetings_view は付けない: 一覧 (GET /meetings, /meetings/:id/attendees) に role 対象の定例の
-- 参加者アドレスが出るため。/meetings/teirei は app:teirei:* だけで通る (drive-share-service policy-table)。
-- Forward-only + idempotent (INSERT OR IGNORE のみ・既存の権限は変えない)。

INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES
  ('role_sys_member','app:teirei:view'),
  ('role_sys_organizer','app:teirei:view'),('role_sys_organizer','app:teirei:edit'),
  ('role_sys_maintainer','app:teirei:view'),('role_sys_maintainer','app:teirei:edit');
