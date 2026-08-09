-- deploy-service (#14).
CREATE TABLE deploy_sites (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE deploy_deployments (
  id         TEXT PRIMARY KEY,
  site_id    TEXT NOT NULL REFERENCES deploy_sites(id),
  status     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_deploy_deployments_site ON deploy_deployments(site_id, created_at);

CREATE TABLE deploy_allowed_zones (
  zone       TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE deploy_dns_changes (
  id         TEXT PRIMARY KEY,
  zone       TEXT NOT NULL,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
