-- namespace: identity | owner: identity-roster (#3)
-- member から calendar:meetings_edit を外す (T-1632・山田さん決め 12/26 C-1300「外す方向で進める」)。
-- 理由: 本番では role_sys_member (65人) が meetings_edit を持っていて、全員が定例を作成・変更・削除でき、
--       Google の招待メールが外へ飛ぶ。付与の出所も理由も不明 (0019 の既定は admin だけ)。
-- 外すのは 1 行だけ: role_sys_member × calendar:meetings_edit。
--   * calendar:meetings_view は残す (member の閲覧はこのまま)。
--   * 他のロール (admin・カスタム 1 ロール) の meetings_edit は触らない。
--   * /teirei は app:teirei:* で通る (0042・0044) ので影響しない。
-- 戻す SQL: INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key) VALUES ('role_sys_member','calendar:meetings_edit');
-- 本番に流すのは佐々木さんの承認のあと。冪等 (もう無ければ何もしない)。

DELETE FROM identity_role_permissions
 WHERE role_id = 'role_sys_member' AND permission_key = 'calendar:meetings_edit';
