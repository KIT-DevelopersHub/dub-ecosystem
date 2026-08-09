-- identity-roster (#3). created_at/updated_at set by app via nowIso() (no DEFAULT clauses).
CREATE TABLE identity_orgs (
  id         TEXT PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE identity_users (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  email        TEXT NOT NULL UNIQUE,
  google_sub   TEXT UNIQUE,
  github_login TEXT UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url   TEXT,
  status       TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE identity_org_members (
  org_id    TEXT NOT NULL REFERENCES identity_orgs(id),
  user_id   TEXT NOT NULL REFERENCES identity_users(id),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE identity_roles (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES identity_orgs(id),
  role_key   TEXT NOT NULL,
  name       TEXT NOT NULL,
  is_system  INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, role_key)
);

CREATE TABLE identity_role_permissions (
  role_id        TEXT NOT NULL REFERENCES identity_roles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE identity_role_assignments (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES identity_users(id),
  role_id       TEXT NOT NULL REFERENCES identity_roles(id) ON DELETE CASCADE,
  org_id        TEXT NOT NULL REFERENCES identity_orgs(id),
  resource_type TEXT,
  resource_id   TEXT,
  granted_by    TEXT NOT NULL,
  granted_at    TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_identity_role_assignments_scope
  ON identity_role_assignments (user_id, role_id, org_id, COALESCE(resource_type, ''), COALESCE(resource_id, ''));
CREATE INDEX idx_identity_role_assignments_user ON identity_role_assignments (user_id, org_id);
