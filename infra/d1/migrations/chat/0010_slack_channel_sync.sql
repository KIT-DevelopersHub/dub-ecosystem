-- namespace: chat | owner: chat-service (#17). DRAFT — 凍結対象外 (linted, gate-excluded).
-- Forward-only add-on (T-1167 段階A / T-1161): Dub ロール ⇄ Slack の dub- チャンネルの照合の元データ。
--  - chat_slack_channel_map : Dub のチャンネル 1 つ ⇄ Slack のチャンネル 1 つ (どちらも 1 対 1)。
--    Slack 側の名前は `dub-` 始まりだけ登録できる (アプリ側で検証)。
--  - chat_channel_roles     : Dub のチャンネルに結んだロール (複数可)。段階A は結ぶだけで、ここから自動で
--    人を動かす処理は無い (Slack への書き込みもしない)。
-- Timestamps are app-supplied (no DDL DEFAULT datetime, D2).
CREATE TABLE chat_slack_channel_map (
  id                 TEXT PRIMARY KEY,
  org_id             TEXT NOT NULL,
  dub_channel_id     TEXT NOT NULL,
  slack_channel_id   TEXT NOT NULL,
  slack_channel_name TEXT NOT NULL,
  version            INTEGER NOT NULL DEFAULT 1,
  created_by         TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_chat_slack_channel_map_dub ON chat_slack_channel_map (org_id, dub_channel_id);
CREATE UNIQUE INDEX idx_chat_slack_channel_map_slack ON chat_slack_channel_map (org_id, slack_channel_id);

CREATE TABLE chat_channel_roles (
  org_id     TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  role_id    TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (channel_id, role_id)
);
CREATE INDEX idx_chat_channel_roles_org ON chat_channel_roles (org_id, role_id);
