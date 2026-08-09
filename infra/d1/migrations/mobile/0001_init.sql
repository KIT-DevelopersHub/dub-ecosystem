-- mobile-bff (#31, MO3). Owned by MO3, aggregated here (deployable false until 9-D).
CREATE TABLE mobile_devices (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  platform    TEXT NOT NULL,
  push_token  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_mobile_devices_user ON mobile_devices(user_id);
