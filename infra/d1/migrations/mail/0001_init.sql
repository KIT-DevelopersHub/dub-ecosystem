-- mail-gateway (#15, frozen shell). CF Email Routing inbound + managed outbound (9-B: SES interim).
CREATE TABLE mail_mailboxes (
  id         TEXT PRIMARY KEY,
  address    TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE mail_send_log (
  id         TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE mail_inbound_seen (
  message_id TEXT PRIMARY KEY,
  seen_at    TEXT NOT NULL
);
