// D1 schema for the `event` namespace. Semantic source of truth for the physical
// migration, which is applied from infra/d1/migrations/event/0001_init.sql (owned
// by infra-d1-seed). The two MUST stay byte-for-byte in lockstep: change this const
// and that .sql together, or reads/writes here will drift from the deployed table.
// Aligned to the FROZEN @dub/types event contract: no slug/venue (dropped in P0b);
// created_by is an internal column (absent from the wire types, used for participants).
import type { Migration } from "@dub/db";

export const EVENT_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0001_init",
  up: `
CREATE TABLE event_events (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  title       TEXT NOT NULL,
  description TEXT,
  phase       TEXT NOT NULL,
  starts_at   TEXT,
  ends_at     TEXT,
  version     INTEGER NOT NULL,
  archived_at TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_event_events_org_phase ON event_events(org_id, phase) WHERE archived_at IS NULL;
CREATE INDEX idx_event_events_org_starts ON event_events(org_id, starts_at);
CREATE TABLE event_actions (
  id          TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL REFERENCES event_events(id),
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  sort_order  INTEGER NOT NULL,
  version     INTEGER NOT NULL,
  archived_at TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_event_actions_event ON event_actions(event_id, sort_order) WHERE archived_at IS NULL;
CREATE INDEX idx_event_actions_kind ON event_actions(event_id, kind);
`.trim(),
};

// Additive follow-up migration (theme-12): the free-form per-event detail store.
// Kept in lockstep with infra/d1/migrations/event/0002_event_details.sql (guarded
// by schema-lockstep.test.ts, same as 0001).
export const EVENT_DETAILS_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0002_event_details",
  up: `
CREATE TABLE event_event_details (
  event_id   TEXT PRIMARY KEY REFERENCES event_events(id),
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`.trim(),
};

// Additive follow-up migration: the shared (org/event-scoped, not per-user) section
// layout for the event detail page — which sections are shown/hidden and their
// order. Kept in lockstep with infra/d1/migrations/event/0003_event_section_layout.sql
// (guarded by schema-lockstep.test.ts, same as 0001/0002). A separate table (not a
// field folded into event_event_details) so a layout reorder's optimistic version
// lock never races a content edit's.
export const EVENT_SECTION_LAYOUT_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0003_event_section_layout",
  up: `
CREATE TABLE event_event_section_layout (
  event_id   TEXT PRIMARY KEY REFERENCES event_events(id),
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`.trim(),
};

// Additive follow-up migration: the free block-editor doc ("イベント編集" しおり
// canvas) for the event hub page — one doc per event, shared by every viewer,
// editable only by event:write roles. Kept in lockstep with
// infra/d1/migrations/event/0004_event_page_layout.sql (guarded by
// schema-lockstep.test.ts, same as 0001/0002/0003). Its own table (not folded into
// event_event_details / event_event_section_layout) so the block-doc's optimistic
// version lock never races a content or section-order edit's.
export const EVENT_PAGE_LAYOUT_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0004_event_page_layout",
  up: `
CREATE TABLE event_event_page_layout (
  event_id   TEXT PRIMARY KEY REFERENCES event_events(id),
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`.trim(),
};

// Additive follow-up migration (#879): structured 会場 / 定員 on event_events, the
// source of truth the AI digest only reads. Lockstep with
// infra/d1/migrations/event/0005_event_venue_capacity.sql.
export const EVENT_VENUE_CAPACITY_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0005_event_venue_capacity",
  up: `
ALTER TABLE event_events ADD COLUMN venue TEXT;
ALTER TABLE event_events ADD COLUMN capacity INTEGER;
`.trim(),
};

// Additive follow-up migration (#879): AI digest (one row per event) + per-source
// last-seen hashes for diff-only runs. Lockstep with
// infra/d1/migrations/event/0006_event_ai_digest.sql.
export const EVENT_AI_DIGEST_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0006_event_ai_digest",
  up: `
CREATE TABLE IF NOT EXISTS event_ai_digests (
  event_id     TEXT PRIMARY KEY REFERENCES event_events(id),
  data         TEXT NOT NULL,
  model        TEXT NOT NULL,
  trigger_kind TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS event_ai_digest_sources (
  event_id   TEXT NOT NULL REFERENCES event_events(id),
  source     TEXT NOT NULL,
  hash       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (event_id, source)
);
`.trim(),
};

// Additive follow-up migration: per-event enabled launcher apps. No row = legacy
// event = every app enabled (no backfill needed). Lockstep with
// infra/d1/migrations/event/0007_event_enabled_apps.sql.
export const EVENT_ENABLED_APPS_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0007_event_enabled_apps",
  up: `
CREATE TABLE IF NOT EXISTS event_event_apps (
  event_id   TEXT PRIMARY KEY REFERENCES event_events(id),
  apps       TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`.trim(),
};

// Additive follow-up migration (T-1240 / N-18): イベント ADR（運営の決定記録）。Lockstep with
// infra/d1/migrations/event/0008_event_adr.sql.
export const EVENT_ADR_SCHEMA_MIGRATION: Migration = {
  namespace: "event",
  id: "0008_event_adr",
  up: `
CREATE TABLE IF NOT EXISTS event_adrs (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES event_events(id),
  seq           INTEGER NOT NULL,
  original_no   TEXT,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL,
  decision      TEXT NOT NULL,
  reason        TEXT NOT NULL,
  body          TEXT NOT NULL,
  author_id     TEXT NOT NULL,
  approver_id   TEXT,
  supersedes_id TEXT,
  submitted_at  TEXT,
  decided_at    TEXT,
  decided_by    TEXT,
  version       INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_event_adrs_event_seq ON event_adrs(event_id, seq);
CREATE INDEX IF NOT EXISTS idx_event_adrs_event_status ON event_adrs(event_id, status);
CREATE TABLE IF NOT EXISTS event_adr_revisions (
  adr_id     TEXT NOT NULL REFERENCES event_adrs(id),
  rev        INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  snapshot   TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (adr_id, rev)
);
CREATE TABLE IF NOT EXISTS event_adr_decisions (
  id         TEXT PRIMARY KEY,
  adr_id     TEXT NOT NULL REFERENCES event_adrs(id),
  outcome    TEXT NOT NULL,
  reason     TEXT,
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_adr_decisions_adr ON event_adr_decisions(adr_id, decided_at);
`.trim(),
};
