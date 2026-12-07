-- namespace: identity | owner: identity-roster (#3)
-- #880 (オーナー指示 2026-12-06): マイタスクとガントは 1 つのアプリ「タスク」になった。ロール管理の行も
-- 1 つ (app:tasks:*)。ガントの画面と gantt-service は app:tasks:* で開けるかを決め、app:gantt:* は
-- 引退 (カタログには残すがロール管理に出さない。policy.RETIRED_APP_ACCESS_KEYS)。
--
-- 古いロールの扱い: マイタスクとガントのどちらかが有効だったロールは、タスクを有効にする。段階は
-- 2 つのうち高い方 (どちらかが「編集」なら編集)。理由:
--   - どちらかだけ無効にしていたロールでも、その人は今日タスクの画面のどちらかを使っている。低い方に
--     合わせると、今日使えている画面が急に開けなくなる (締め出し)。高い方なら誰も今日の作業を失わない。
--   - どちらも task:read / task:write という同じタスクのデータを読み書きしていて、見せ方が違うだけ。
--     片方だけ有効でも、データとしては既に触れていた。
--   - ガントだけ無効にしていたロールはガントも見えるようになる (広がるのはこの向きだけ)。狭めたい
--     ロールは、ロール管理で「タスク」を閲覧/無効にすれば両方に効く。
--
-- app:gantt:* の行は消さない: この SQL を先に当てても、古いコード (app:gantt:* でガントを開く) が
-- そのまま動くように。新しいコードはこの鍵を読まず、ロールを保存するたびに app:tasks:* へ畳む
-- (policy.normalizeAppAccessKeys)。
--
-- 自動適用されない (deploy.yml の migration は no-op、staging も data migration は届かない)。
-- 本番はデプロイ (main へのマージ) の前に手で当てること。未適用でデプロイすると、ガントだけ有効だった
-- ロールがガントを開けなくなる。Forward-only + idempotent (INSERT OR IGNORE、既存の付与から SELECT
-- するのでカスタムロールも対象)。

INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key)
  SELECT role_id, 'app:tasks:view' FROM identity_role_permissions
  WHERE permission_key IN ('app:gantt:view', 'app:gantt:edit');
INSERT OR IGNORE INTO identity_role_permissions (role_id, permission_key)
  SELECT role_id, 'app:tasks:edit' FROM identity_role_permissions
  WHERE permission_key = 'app:gantt:edit';
