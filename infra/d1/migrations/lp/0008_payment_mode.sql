-- lp-analytics service — lp_ namespace. Stripe 決済モード（運用ゲート = 実行時フラグ）と切替の監査ログ。
-- 既定はテストモード。ライブ決済は 3 ゲート（鍵 / wrangler 本番 vars の STRIPE_LIVE_ALLOWED / このフラグ）が
-- 全部揃った時だけ有効になる。フラグ単体では何も起きない（サーバーが毎リクエスト 3 つを判定する）。
-- lp_payment_mode     = サイトごとの現在値。行が無い = OFF（テスト）。
-- lp_payment_mode_log = 誰がいつ ON / OFF にしたか。ON の時はプリフライト結果 (JSON) も残す。削除しない。
-- 追加のみ。CREATE / index は IF NOT EXISTS（再実行できる）。

CREATE TABLE IF NOT EXISTS lp_payment_mode (
  site          TEXT PRIMARY KEY,
  live_enabled  INTEGER NOT NULL DEFAULT 0,
  updated_by    TEXT,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lp_payment_mode_log (
  id              TEXT PRIMARY KEY,
  site            TEXT NOT NULL,
  live_enabled    INTEGER NOT NULL,
  actor           TEXT NOT NULL,
  at              TEXT NOT NULL,
  preflight_json  TEXT
);

CREATE INDEX IF NOT EXISTS idx_lp_payment_mode_log_site ON lp_payment_mode_log(site, at);
