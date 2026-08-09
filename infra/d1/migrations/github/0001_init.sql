-- github-sync (#12).
CREATE TABLE github_repos (
  id         TEXT PRIMARY KEY,
  full_name  TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE github_links (
  id         TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL,
  repo       TEXT NOT NULL,
  issue_number INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_github_links_task ON github_links(task_id);

CREATE TABLE github_sync_runs (
  id         TEXT PRIMARY KEY,
  scope      TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE github_processed_deliveries (
  delivery_id TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL
);
