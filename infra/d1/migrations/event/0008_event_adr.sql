-- namespace: event | owner: event-service (#4). Additive: イベント ADR（運営の決定記録）。
-- 作成 → 提出 → 確定（差し戻しは下書きに戻る）。確定後の本文は変えない（置き換えは新しい ADR で、
-- supersedes_id に前の ADR を残す）。提出・確定のたびに本文の写し（revisions）と判断の記録
-- （decisions）を残す＝元のデータは消さない。event_id は event_events.id。IF NOT EXISTS: re-runnable。
CREATE TABLE IF NOT EXISTS event_adrs (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES event_events(id),
  seq           INTEGER NOT NULL,
  original_no   TEXT,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL,
  decision      TEXT NOT NULL,
  reason        TEXT NOT NULL,
  body          TEXT NOT NULL,
  author_id     TEXT NOT NULL,
  approver_id   TEXT,
  supersedes_id TEXT,
  submitted_at  TEXT,
  decided_at    TEXT,
  decided_by    TEXT,
  version       INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_event_adrs_event_seq ON event_adrs(event_id, seq);
CREATE INDEX IF NOT EXISTS idx_event_adrs_event_status ON event_adrs(event_id, status);
CREATE TABLE IF NOT EXISTS event_adr_revisions (
  adr_id     TEXT NOT NULL REFERENCES event_adrs(id),
  rev        INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  snapshot   TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (adr_id, rev)
);
CREATE TABLE IF NOT EXISTS event_adr_decisions (
  id         TEXT PRIMARY KEY,
  adr_id     TEXT NOT NULL REFERENCES event_adrs(id),
  outcome    TEXT NOT NULL,
  reason     TEXT,
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_adr_decisions_adr ON event_adr_decisions(adr_id, decided_at);
