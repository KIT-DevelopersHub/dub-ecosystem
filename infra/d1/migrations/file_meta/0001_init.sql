-- file-meta (#9). file_meta_links is the single source of file<->target links.
CREATE TABLE file_meta_files (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  owner_id    TEXT NOT NULL,
  visibility  TEXT NOT NULL,
  archived_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE file_meta_links (
  file_id     TEXT NOT NULL REFERENCES file_meta_files(id),
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (file_id, target_type, target_id)
);
CREATE INDEX idx_file_meta_links_target ON file_meta_links(target_type, target_id);

CREATE TABLE file_meta_tags (
  file_id TEXT NOT NULL REFERENCES file_meta_files(id),
  tag     TEXT NOT NULL,
  PRIMARY KEY (file_id, tag)
);
