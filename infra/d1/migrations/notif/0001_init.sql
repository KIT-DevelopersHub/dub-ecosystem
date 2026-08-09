-- notification (#8). in_app only in P0, other channels are adapter stubs.
CREATE TABLE notif_notifications (
  id         TEXT PRIMARY KEY,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE notif_inbox (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  notification_id TEXT NOT NULL REFERENCES notif_notifications(id),
  read_at         TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_notif_inbox_user ON notif_inbox(user_id, read_at);

CREATE TABLE notif_preferences (
  user_id    TEXT NOT NULL,
  channel    TEXT NOT NULL,
  enabled    INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, channel)
);

CREATE TABLE notif_deliveries (
  id              TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL REFERENCES notif_notifications(id),
  channel         TEXT NOT NULL,
  status          TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
