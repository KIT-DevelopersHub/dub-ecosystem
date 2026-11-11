-- namespace: driveshare | owner: drive-share-service (calendar share mail, once per member per calendar)
-- Additive. Rows outlive an unshare so a re-share / repair / retry never mails again. The INSERT
-- seeds every existing share: those were made with Google's default sendNotifications=true.
CREATE TABLE driveshare_meeting_calendar_acl_notice (
  org_id      TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  email       TEXT NOT NULL,
  notified_at TEXT NOT NULL,
  PRIMARY KEY (org_id, calendar_id, email)
);
INSERT OR IGNORE INTO driveshare_meeting_calendar_acl_notice (org_id, calendar_id, email, notified_at)
  SELECT org_id, calendar_id, email, '' FROM driveshare_meeting_calendar_acl;
