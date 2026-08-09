-- infra-d1-seed (#28). seed_runs is append-only (timestamp-exempt: only applied_at).
CREATE TABLE seed_runs (
  id           TEXT PRIMARY KEY,
  dataset      TEXT NOT NULL,
  run_id       TEXT NOT NULL,
  fixture_hash TEXT NOT NULL,
  applied_at   TEXT NOT NULL,
  UNIQUE (dataset, run_id, fixture_hash)
);
