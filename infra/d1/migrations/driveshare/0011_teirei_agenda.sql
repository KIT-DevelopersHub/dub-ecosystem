-- namespace: driveshare | owner: drive-share-service (定例 Meeting: 議題欄 = 進行のための議題リスト)
-- The 定例 Meeting app's agenda (議題) per occurrence (JST date) of a recurring calendar meeting.
-- One row per agenda item; position orders them (0-based, written by the service). Forward-only:
-- a NEW table, no existing table is altered (D2: timestamps are written by the service, never DDL DEFAULT).
-- slide_page_id optionally points at one page of the occurrence's 資料 (driveshare_teirei_docs kind=slides)
-- so the screen can show that slide while the item is in progress.
-- No FK to driveshare_meetings (same reason as 0006/0007): deleting a meeting must not fail on these.
CREATE TABLE IF NOT EXISTS driveshare_teirei_agenda (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  meeting_id    TEXT NOT NULL,
  date          TEXT NOT NULL,
  position      INTEGER NOT NULL,
  title         TEXT NOT NULL,
  minutes       INTEGER,
  slide_page_id TEXT,
  status        TEXT NOT NULL CHECK (status IN ('todo','doing','done')),
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_driveshare_teirei_agenda_occ ON driveshare_teirei_agenda(meeting_id, date, position);
CREATE INDEX IF NOT EXISTS idx_driveshare_teirei_agenda_org ON driveshare_teirei_agenda(org_id, meeting_id);
