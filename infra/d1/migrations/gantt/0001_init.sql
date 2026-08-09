-- gantt-service (#6). View states only (read model over task/event).
CREATE TABLE gantt_view_states (
  id         TEXT PRIMARY KEY,
  event_id   TEXT NOT NULL,
  owner_id   TEXT NOT NULL,
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_gantt_view_states_event ON gantt_view_states(event_id);
