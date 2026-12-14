-- namespace: driveshare | owner: drive-share-service (定例 Meeting: 当日 12:00 (JST) の Slack リマインド)
-- Per recurring meeting: where (Slack channel) and what (message template) the same-day reminder posts.
-- No FK to driveshare_meetings (same reason as 0006/0007): deleting a meeting must not fail on these.
-- The log row is the "already sent" guard: one row per meeting x occurrence date, claimed before the
-- post so two alarms can never post the same reminder twice.
-- All timestamps are written by the service (nowIso), never via DDL DEFAULT (D2).
CREATE TABLE driveshare_teirei_reminders (
  org_id           TEXT NOT NULL,
  meeting_id       TEXT NOT NULL PRIMARY KEY,
  enabled          INTEGER NOT NULL,
  channel_id       TEXT NOT NULL,
  channel_name     TEXT,
  sender_name      TEXT,
  message          TEXT,
  meet_url         TEXT,
  number_base_date TEXT,
  number_base_no   INTEGER,
  updated_by       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE TABLE driveshare_teirei_reminder_log (
  org_id     TEXT NOT NULL,
  meeting_id TEXT NOT NULL,
  date       TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('sending','sent','failed')),
  slack_ts   TEXT,
  error_code TEXT,
  claimed_at TEXT NOT NULL,
  sent_at    TEXT,
  PRIMARY KEY (meeting_id, date)
);
