-- namespace: chat | owner: chat-service (#17). DRAFT — 凍結対象外 (linted, gate-excluded).
-- Forward-only add-on: Slack bot アプリ (/chat/events/:eventId/slack-bots)。イベントの中のアプリなので
-- 1 行 = あるイベントのボット 1 つ (投稿先チャンネル・定型メッセージ)。event_id は必須で、作成後は変えない。
-- 送信は chat-service の SLACK_BOT_TOKEN (Worker secret) で行い、トークンはここに持たない。
-- last_error_* は直近の送信の失敗 (成功で NULL に戻す)。
-- Timestamps are app-supplied (no DDL DEFAULT datetime, D2).
CREATE TABLE chat_slack_bots (
  id                 TEXT PRIMARY KEY,
  org_id             TEXT NOT NULL,
  name               TEXT NOT NULL,
  slack_channel_id   TEXT NOT NULL,
  slack_channel_name TEXT NOT NULL,
  event_id           TEXT NOT NULL,
  message            TEXT NOT NULL,
  version            INTEGER NOT NULL DEFAULT 1,
  last_sent_at       TEXT,
  last_error_code    TEXT,
  last_error_message TEXT,
  created_by         TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX idx_chat_slack_bots_event ON chat_slack_bots (org_id, event_id, created_at);
