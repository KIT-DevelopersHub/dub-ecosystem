-- mail-gateway (T-914) — 本人だけが読める受信箱 (private mailbox). Additive, forward-only.
-- Mirror: services/mail-gateway/db/0030_private_mailbox.sql (byte-identical; infra is the 正本).
--
-- A row here marks one roster user's mailbox as PRIVATE. Their mail is then hidden from
-- every other account, whatever that account's permissions:
--   - mail:read_all oversight (admin / maintainer / info@ / admin@)   → excluded
--   - mail:read_role_shared / ロール間の閲覧 (0015 / 0018)              → excluded
--   - 班・チームの閲覧 (#942 mail:read_managed)                          → 403
--   - the archive@ auto-CC copy of their sends (matched by `email`)     → excluded
-- The owner still sees everything as before. Nothing is deleted or rewritten: mail rows stay,
-- only visibility changes. Turning it off stamps `disabled_at` (the row is kept as a record,
-- no physical DELETE), which restores the previous behaviour exactly.
--   owner_user_id : identity userId of the mailbox owner
--   email         : lowercased roster address of the owner (hides archive@ copies of sends)
--   enabled_at    : when it was (last) turned on
--   disabled_at   : NULL = private now; set = turned off at that time
CREATE TABLE IF NOT EXISTS mail_private_mailbox (
  owner_user_id TEXT PRIMARY KEY,
  email         TEXT NOT NULL,
  enabled_at    TEXT NOT NULL,
  disabled_at   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_private_mailbox_email ON mail_private_mailbox(email);
