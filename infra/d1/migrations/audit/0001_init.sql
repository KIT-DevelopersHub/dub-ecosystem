-- audit-log (#10). Append-only. audit_logs is timestamp-exempt (D13). Seeded via INSERT OR IGNORE.
CREATE TABLE audit_logs (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  details_json TEXT,
  request_id  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_audit_logs_action ON audit_logs(action, created_at);
CREATE INDEX idx_audit_logs_target ON audit_logs(target_type, target_id);
