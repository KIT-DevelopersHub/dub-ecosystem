-- namespace: driveshare | owner: drive-share-service (カレンダー > ミーティング: Meet の議事録)
-- A Meeting's Meet transcript (kind=transcript) and Gemini notes (kind=notes), read after the
-- conference by the hourly MeetingSyncDO and shown in the Meeting detail. The text lives here only
-- (never shared on Drive). One row per occurrence × conference × kind. A row with
-- conference_record = '' is the ledger of an occurrence where no conference was found (yet).
-- status: pending (partial / not yet readable: retried), done, none (conference had no artifact),
-- no_conference, gave_up. Google drops transcript entries 30 days after the meeting, so a pending
-- row is retried hourly until it is read or the window closes.
-- No FK to driveshare_meetings (same reason as 0006): deleting a meeting must not fail on these.
CREATE TABLE driveshare_meeting_minutes (
  meeting_id         TEXT NOT NULL,
  occurrence_date    TEXT NOT NULL,
  conference_record  TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('transcript','notes')),
  text               TEXT NOT NULL DEFAULT '',
  docs_document_id   TEXT,
  status             TEXT NOT NULL CHECK (status IN ('pending','done','none','no_conference','gave_up')),
  attempts           INTEGER NOT NULL DEFAULT 0,
  fetched_at         TEXT NOT NULL,
  PRIMARY KEY (meeting_id, occurrence_date, conference_record, kind)
);
CREATE INDEX idx_driveshare_meeting_minutes_date ON driveshare_meeting_minutes(occurrence_date);
