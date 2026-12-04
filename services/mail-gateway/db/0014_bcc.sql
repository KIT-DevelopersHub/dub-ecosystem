-- mail-gateway (Bcc 送信) — blind-copy recipients of an outbound / scheduled send.
-- Mirror of infra/d1/migrations/mail/0014_bcc.sql (kept byte-identical; infra is the
-- 正本 / runner, the service copy backs the in-memory test schema).
-- Additive, forward-only; one nullable column each on mail_send_log (0001) and
-- mail_scheduled (0010).
--   bcc_json : JSON MailAddress[] of Bcc recipients. Sender-only data: it is handed to
--              the provider envelope and NEVER written to a MIME header. NULL/'[]' = none,
--              or a row stored before this migration.
ALTER TABLE mail_send_log ADD COLUMN bcc_json TEXT;
ALTER TABLE mail_scheduled ADD COLUMN bcc_json TEXT;
