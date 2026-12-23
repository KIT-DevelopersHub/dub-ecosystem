-- namespace: sns | owner: sns-service
-- インスタのストーリーの送信記録。元のファイルは R2 (dub-file-attachments の sns/ 以下) に残す（消さない）。
-- Meta の鍵（トークン）はここに置かない（sns-service の secret）。
CREATE TABLE IF NOT EXISTS sns_posts (
  id                 TEXT PRIMARY KEY,           -- newId('snp')
  provider           TEXT NOT NULL,              -- 'instagram'
  kind               TEXT NOT NULL,              -- 'story_image' | 'story_video'
  original_name      TEXT NOT NULL,              -- 選んだファイルの名前
  r2_key             TEXT NOT NULL,              -- R2 dub-file-attachments のキー (sns/<id>)。送ったあとも消さない
  content_type       TEXT NOT NULL,
  size_bytes         INTEGER NOT NULL,
  status             TEXT NOT NULL,              -- queued | container_created | publishing | published | failed
  meta_container_id  TEXT,
  meta_media_id      TEXT,
  error_code         TEXT,
  error_message      TEXT,
  mode               TEXT NOT NULL,              -- 'live' | 'mock' (どちらで送ったか)
  created_by         TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  last_checked_at    TEXT,
  published_at       TEXT
);
CREATE INDEX IF NOT EXISTS sns_posts_created_idx ON sns_posts (created_at DESC);
