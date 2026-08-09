-- webhook-ingest (#13). webhook_deliveries (renamed plural, theme3 D10).
CREATE TABLE webhook_deliveries (
  id          TEXT PRIMARY KEY,
  source      TEXT NOT NULL,
  external_id TEXT,
  status      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_webhook_deliveries_source ON webhook_deliveries(source, created_at);
