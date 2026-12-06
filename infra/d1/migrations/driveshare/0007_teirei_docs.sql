-- namespace: driveshare | owner: drive-share-service (定例 Meeting: カレンダーの定例 × Drive の議事録・資料)
-- The 定例 Meeting app links, per occurrence (JST date) of a recurring calendar meeting, one Google
-- Doc (議事録 = minutes) and one Google Slides (資料 = slides). The files live on Drive only; this is
-- just the occurrence × kind → Drive file id index, plus each meeting's templates / folder.
-- No FK to driveshare_meetings (same reason as 0006): deleting a meeting must not fail on these.
CREATE TABLE driveshare_teirei_docs (
  org_id     TEXT NOT NULL,
  meeting_id TEXT NOT NULL,
  date       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('minutes','slides')),
  file_id    TEXT NOT NULL,
  name       TEXT NOT NULL,
  origin     TEXT NOT NULL CHECK (origin IN ('previous','template','blank','linked')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (meeting_id, date, kind)
);
CREATE INDEX idx_driveshare_teirei_docs_org ON driveshare_teirei_docs(org_id, meeting_id);
CREATE TABLE driveshare_teirei_settings (
  org_id              TEXT NOT NULL,
  meeting_id          TEXT NOT NULL PRIMARY KEY,
  minutes_template_id TEXT,
  slides_template_id  TEXT,
  folder_id           TEXT,
  updated_by          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
