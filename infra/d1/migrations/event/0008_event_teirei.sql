-- namespace: event | owner: event-service (#4). Additive: 定例 Meeting アプリ (/events/:id/teirei)。
-- event_teirei_meetings = イベントの中の定例 (毎週◯曜 何時・場所)。event_id は作成後に変えない。
-- event_teirei_sessions = その回 (第N回・日付)。中身 (アジェンダ・出欠・決まったこと・宿題) は @dub/types
-- teirei.SessionContent の JSON を content に 1 本で持ち、回ごとに楽観ロック (version) で保存する。
-- 定例を消すと回も消す (アプリ側で同じ batch)。Timestamps are app-supplied (no DDL DEFAULT datetime, D2).
CREATE TABLE IF NOT EXISTS event_teirei_meetings (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  event_id   TEXT NOT NULL REFERENCES event_events(id),
  title      TEXT NOT NULL,
  weekday    INTEGER NOT NULL,
  start_time TEXT NOT NULL,
  location   TEXT NOT NULL,
  url        TEXT NOT NULL,
  version    INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_teirei_meetings_event ON event_teirei_meetings (org_id, event_id, created_at);
CREATE TABLE IF NOT EXISTS event_teirei_sessions (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  meeting_id TEXT NOT NULL REFERENCES event_teirei_meetings(id),
  event_id   TEXT NOT NULL,
  number     INTEGER NOT NULL,
  date       TEXT NOT NULL,
  content    TEXT NOT NULL,
  version    INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (meeting_id, number)
);
