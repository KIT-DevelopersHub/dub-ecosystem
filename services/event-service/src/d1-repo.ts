// D1-backed EventRepo. Owns namespace `event_*` only (enforced by @dub/db strict
// client). All timestamps come from the service (nowIso), never DDL DEFAULT (D2).
import type { DbClient } from "@dub/db";
import type { common, event } from "@dub/types";
import type {
  EventRepo,
  EventRow,
  ActionRow,
  AdrRow,
  AdrStatus,
  AdrRevisionRow,
  AdrDecisionRow,
  EventDetailsRow,
  EventDetailsData,
  EventSectionLayoutRow,
  EventSectionLayoutData,
  EventPageLayoutRow,
  EventPageLayoutData,
  EventAppsRow,
  Keyset,
} from "./types";
import {
  EMPTY_EVENT_DETAILS,
  normalizeEventDetails,
  EMPTY_EVENT_SECTION_LAYOUT,
  normalizeEventSectionLayout,
  EMPTY_EVENT_PAGE_LAYOUT,
  normalizeEventPageLayout,
} from "./domain";

interface EventDbRow {
  id: string;
  org_id: string;
  title: string;
  description: string | null;
  phase: string;
  starts_at: string | null;
  ends_at: string | null;
  venue?: string | null;
  capacity?: number | null;
  archived_at: string | null;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}
interface ActionDbRow {
  id: string;
  event_id: string;
  kind: string;
  title: string;
  sort_order: number;
  archived_at: string | null;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface AdrDbRow {
  id: string;
  event_id: string;
  seq: number;
  original_no: string | null;
  title: string;
  status: string;
  decision: string;
  reason: string;
  body: string;
  author_id: string;
  approver_id: string | null;
  supersedes_id: string | null;
  submitted_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}
interface AdrDecisionDbRow {
  id: string;
  adr_id: string;
  outcome: string;
  reason: string | null;
  decided_by: string;
  decided_at: string;
}
function toAdrRow(r: AdrDbRow): AdrRow {
  return {
    id: r.id,
    eventId: r.event_id,
    seq: r.seq,
    originalNo: r.original_no,
    title: r.title,
    status: r.status as AdrStatus,
    decision: r.decision,
    reason: r.reason,
    body: r.body,
    authorId: r.author_id,
    approverId: r.approver_id,
    supersedesId: r.supersedes_id,
    submittedAt: r.submitted_at,
    decidedAt: r.decided_at,
    decidedBy: r.decided_by,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

interface EventDetailsDbRow {
  event_id: string;
  data: string;
  version: number;
  updated_by: string;
  updated_at: string;
}

function parseDetailsData(json: string): EventDetailsData {
  try {
    // Single source of truth for coercion/bounds — also fills in any fields added
    // after this row was written (the store is additive; no migration on new keys).
    return normalizeEventDetails(JSON.parse(json) as Partial<EventDetailsData>);
  } catch {
    return { ...EMPTY_EVENT_DETAILS };
  }
}
function toDetailsRow(r: EventDetailsDbRow): EventDetailsRow {
  return {
    eventId: r.event_id,
    data: parseDetailsData(r.data),
    version: r.version,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  };
}

// event_event_section_layout row shape is identical to event_event_details (event_id
// PK + JSON data blob + version); kept as its own table (see schema.ts) so the two
// optimistic version locks never collide.
type EventSectionLayoutDbRow = EventDetailsDbRow;

function parseSectionLayoutData(json: string): EventSectionLayoutData {
  try {
    return normalizeEventSectionLayout(JSON.parse(json) as Partial<EventSectionLayoutData>);
  } catch {
    return { ...EMPTY_EVENT_SECTION_LAYOUT };
  }
}
function toSectionLayoutRow(r: EventSectionLayoutDbRow): EventSectionLayoutRow {
  return {
    eventId: r.event_id,
    data: parseSectionLayoutData(r.data),
    version: r.version,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  };
}

// event_event_page_layout row shape is identical to event_event_details (event_id
// PK + JSON data blob + version); its own table (see schema.ts) so the block-doc's
// optimistic version lock never collides with details/section-layout.
type EventPageLayoutDbRow = EventDetailsDbRow;

function parsePageLayoutData(json: string): EventPageLayoutData {
  try {
    return normalizeEventPageLayout(JSON.parse(json) as Partial<EventPageLayoutData>);
  } catch {
    return { ...EMPTY_EVENT_PAGE_LAYOUT };
  }
}
function toPageLayoutRow(r: EventPageLayoutDbRow): EventPageLayoutRow {
  return {
    eventId: r.event_id,
    data: parsePageLayoutData(r.data),
    version: r.version,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  };
}

interface EventAppsDbRow {
  event_id: string;
  apps: string;
  updated_by: string;
  updated_at: string;
}

function parseApps(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function toEventRow(r: EventDbRow): EventRow {
  return {
    id: r.id,
    orgId: r.org_id,
    title: r.title,
    description: r.description,
    phase: r.phase as event.EventPhase,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    venue: r.venue ?? null,
    capacity: r.capacity ?? null,
    archivedAt: r.archived_at,
    version: r.version,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function toActionRow(r: ActionDbRow): ActionRow {
  return {
    id: r.id,
    eventId: r.event_id,
    kind: r.kind,
    title: r.title,
    sortOrder: r.sort_order,
    archivedAt: r.archived_at,
    version: r.version,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createD1EventRepo(db: DbClient): EventRepo {
  return {
    async createEvent(row: EventRow): Promise<void> {
      await db.run(
        `INSERT INTO event_events
          (id, org_id, title, description, phase, starts_at, ends_at, venue, capacity, version, archived_at, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.orgId, row.title, row.description, row.phase, row.startsAt, row.endsAt,
        row.venue ?? null, row.capacity ?? null, row.version, row.archivedAt, row.createdBy, row.createdAt, row.updatedAt,
      );
    },

    async getEvent(id: common.EventId): Promise<EventRow | null> {
      const r = await db.first<EventDbRow>(`SELECT * FROM event_events WHERE id = ?`, id);
      return r ? toEventRow(r) : null;
    },

    async listEvents(q): Promise<EventRow[]> {
      const where: string[] = ["org_id = ?"];
      const binds: unknown[] = [q.orgId];
      if (!q.includeArchived) where.push("archived_at IS NULL");
      if (q.phase) {
        where.push("phase = ?");
        binds.push(q.phase);
      }
      if (q.startsAfter) {
        where.push("starts_at IS NOT NULL AND starts_at >= ?");
        binds.push(q.startsAfter);
      }
      let order: string;
      if (q.sort === "startsAt") {
        if (q.after) {
          // keyset over (starts_at NULLS LAST, id)
          const s = q.after.s ?? null;
          if (s === null) {
            where.push("(starts_at IS NULL AND id > ?)");
            binds.push(q.after.id);
          } else {
            where.push("(starts_at > ? OR (starts_at = ? AND id > ?) OR starts_at IS NULL)");
            binds.push(s, s, q.after.id);
          }
        }
        order = "ORDER BY starts_at IS NULL, starts_at ASC, id ASC";
      } else {
        if (q.after) {
          where.push("id > ?");
          binds.push(q.after.id);
        }
        order = "ORDER BY id ASC";
      }
      binds.push(q.limit);
      const rows = await db.all<EventDbRow>(
        `SELECT * FROM event_events WHERE ${where.join(" AND ")} ${order} LIMIT ?`,
        ...binds,
      );
      return rows.map(toEventRow);
    },

    async updateEvent(next: EventRow, expectedVersion: number): Promise<boolean> {
      const res = await db.run(
        `UPDATE event_events SET
           title = ?, description = ?, phase = ?, starts_at = ?, ends_at = ?,
           venue = ?, capacity = ?, archived_at = ?, version = ?, updated_at = ?
         WHERE id = ? AND version = ?`,
        next.title, next.description, next.phase, next.startsAt, next.endsAt,
        next.venue ?? null, next.capacity ?? null, next.archivedAt, next.version, next.updatedAt, next.id, expectedVersion,
      );
      return res.meta.changes > 0;
    },

    async createAction(row: ActionRow): Promise<void> {
      await db.run(
        `INSERT INTO event_actions
          (id, event_id, kind, title, sort_order, archived_at, version, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.eventId, row.kind, row.title, row.sortOrder, row.archivedAt,
        row.version, row.createdBy, row.createdAt, row.updatedAt,
      );
    },

    async getAction(id: common.ActionId): Promise<ActionRow | null> {
      const r = await db.first<ActionDbRow>(`SELECT * FROM event_actions WHERE id = ?`, id);
      return r ? toActionRow(r) : null;
    },

    async listActions(q): Promise<ActionRow[]> {
      const where: string[] = ["event_id = ?"];
      const binds: unknown[] = [q.eventId];
      if (!q.includeArchived) where.push("archived_at IS NULL");
      if (q.kind) {
        where.push("kind = ?");
        binds.push(q.kind);
      }
      if (q.after) {
        // keyset over (sort_order, id) to match the ORDER BY
        where.push("(sort_order > ? OR (sort_order = ? AND id > ?))");
        const n = q.after.n ?? 0;
        binds.push(n, n, q.after.id);
      }
      binds.push(q.limit);
      const rows = await db.all<ActionDbRow>(
        `SELECT * FROM event_actions WHERE ${where.join(" AND ")} ORDER BY sort_order ASC, id ASC LIMIT ?`,
        ...binds,
      );
      return rows.map(toActionRow);
    },

    async updateAction(next: ActionRow, expectedVersion: number): Promise<boolean> {
      const res = await db.run(
        `UPDATE event_actions SET
           kind = ?, title = ?, sort_order = ?, archived_at = ?, version = ?, updated_at = ?
         WHERE id = ? AND version = ?`,
        next.kind, next.title, next.sortOrder, next.archivedAt, next.version, next.updatedAt,
        next.id, expectedVersion,
      );
      return res.meta.changes > 0;
    },

    async actionsForEvent(eventId: common.EventId, cap: number): Promise<ActionRow[]> {
      const rows = await db.all<ActionDbRow>(
        `SELECT * FROM event_actions WHERE event_id = ? AND archived_at IS NULL ORDER BY sort_order ASC, id ASC LIMIT ?`,
        eventId, cap,
      );
      return rows.map(toActionRow);
    },

    async maxSortOrder(eventId: common.EventId): Promise<number> {
      const r = await db.first<{ m: number | null }>(
        `SELECT MAX(sort_order) AS m FROM event_actions WHERE event_id = ?`,
        eventId,
      );
      return r?.m ?? 0;
    },

    async getEventDetails(eventId: common.EventId): Promise<EventDetailsRow | null> {
      const r = await db.first<EventDetailsDbRow>(
        `SELECT * FROM event_event_details WHERE event_id = ?`,
        eventId,
      );
      return r ? toDetailsRow(r) : null;
    },

    async upsertEventDetails(next: EventDetailsRow, expectedVersion: number): Promise<boolean> {
      const dataJson = JSON.stringify(next.data);
      if (expectedVersion === 0) {
        // Create. INSERT OR IGNORE returns changes=0 if a row already exists,
        // which the service surfaces as a version conflict (someone raced us).
        const res = await db.run(
          `INSERT OR IGNORE INTO event_event_details
             (event_id, data, version, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          next.eventId, dataJson, next.version, next.updatedBy, next.updatedAt,
        );
        return res.meta.changes > 0;
      }
      const res = await db.run(
        `UPDATE event_event_details SET data = ?, version = ?, updated_by = ?, updated_at = ?
         WHERE event_id = ? AND version = ?`,
        dataJson, next.version, next.updatedBy, next.updatedAt, next.eventId, expectedVersion,
      );
      return res.meta.changes > 0;
    },

    async getEventSectionLayout(eventId: common.EventId): Promise<EventSectionLayoutRow | null> {
      const r = await db.first<EventSectionLayoutDbRow>(
        `SELECT * FROM event_event_section_layout WHERE event_id = ?`,
        eventId,
      );
      return r ? toSectionLayoutRow(r) : null;
    },

    async upsertEventSectionLayout(next: EventSectionLayoutRow, expectedVersion: number): Promise<boolean> {
      const dataJson = JSON.stringify(next.data);
      if (expectedVersion === 0) {
        const res = await db.run(
          `INSERT OR IGNORE INTO event_event_section_layout
             (event_id, data, version, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          next.eventId, dataJson, next.version, next.updatedBy, next.updatedAt,
        );
        return res.meta.changes > 0;
      }
      const res = await db.run(
        `UPDATE event_event_section_layout SET data = ?, version = ?, updated_by = ?, updated_at = ?
         WHERE event_id = ? AND version = ?`,
        dataJson, next.version, next.updatedBy, next.updatedAt, next.eventId, expectedVersion,
      );
      return res.meta.changes > 0;
    },

    async getEventPageLayout(eventId: common.EventId): Promise<EventPageLayoutRow | null> {
      const r = await db.first<EventPageLayoutDbRow>(
        `SELECT * FROM event_event_page_layout WHERE event_id = ?`,
        eventId,
      );
      return r ? toPageLayoutRow(r) : null;
    },

    async upsertEventPageLayout(next: EventPageLayoutRow, expectedVersion: number): Promise<boolean> {
      const dataJson = JSON.stringify(next.data);
      if (expectedVersion === 0) {
        const res = await db.run(
          `INSERT OR IGNORE INTO event_event_page_layout
             (event_id, data, version, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          next.eventId, dataJson, next.version, next.updatedBy, next.updatedAt,
        );
        return res.meta.changes > 0;
      }
      const res = await db.run(
        `UPDATE event_event_page_layout SET data = ?, version = ?, updated_by = ?, updated_at = ?
         WHERE event_id = ? AND version = ?`,
        dataJson, next.version, next.updatedBy, next.updatedAt, next.eventId, expectedVersion,
      );
      return res.meta.changes > 0;
    },

    async createAdr(row: Omit<AdrRow, "seq">): Promise<AdrRow> {
      // seq は INSERT と同じ 1 文で MAX+1（同時に作っても連番が重ならない。重なったら UNIQUE で失敗）。
      await db.run(
        `INSERT INTO event_adrs
           (id, event_id, seq, original_no, title, status, decision, reason, body, author_id, approver_id,
            supersedes_id, submitted_at, decided_at, decided_by, version, created_at, updated_at)
         SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           FROM event_adrs WHERE event_id = ?`,
        row.id, row.eventId, row.originalNo, row.title, row.status, row.decision, row.reason, row.body,
        row.authorId, row.approverId, row.supersedesId, row.submittedAt, row.decidedAt, row.decidedBy,
        row.version, row.createdAt, row.updatedAt, row.eventId,
      );
      const r = await db.first<AdrDbRow>(`SELECT * FROM event_adrs WHERE id = ?`, row.id);
      if (!r) throw new Error("event_adrs insert lost");
      return toAdrRow(r);
    },

    async getAdr(id: string): Promise<AdrRow | null> {
      const r = await db.first<AdrDbRow>(`SELECT * FROM event_adrs WHERE id = ?`, id);
      return r ? toAdrRow(r) : null;
    },

    async listAdrs(q): Promise<AdrRow[]> {
      const rows = q.status
        ? await db.all<AdrDbRow>(`SELECT * FROM event_adrs WHERE event_id = ? AND status = ? ORDER BY seq ASC`, q.eventId, q.status)
        : await db.all<AdrDbRow>(`SELECT * FROM event_adrs WHERE event_id = ? ORDER BY seq ASC`, q.eventId);
      return rows.map(toAdrRow);
    },

    async updateAdr(next: AdrRow, expectedVersion: number): Promise<boolean> {
      const res = await db.run(
        `UPDATE event_adrs SET
           original_no = ?, title = ?, status = ?, decision = ?, reason = ?, body = ?, approver_id = ?,
           submitted_at = ?, decided_at = ?, decided_by = ?, version = ?, updated_at = ?
         WHERE id = ? AND version = ?`,
        next.originalNo, next.title, next.status, next.decision, next.reason, next.body, next.approverId,
        next.submittedAt, next.decidedAt, next.decidedBy, next.version, next.updatedAt,
        next.id, expectedVersion,
      );
      return res.meta.changes > 0;
    },

    async addAdrRevision(row: AdrRevisionRow): Promise<void> {
      await db.run(
        `INSERT INTO event_adr_revisions (adr_id, rev, kind, snapshot, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        row.adrId, row.rev, row.kind, JSON.stringify(row.snapshot), row.createdBy, row.createdAt,
      );
    },

    async addAdrDecision(row: AdrDecisionRow): Promise<void> {
      await db.run(
        `INSERT INTO event_adr_decisions (id, adr_id, outcome, reason, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?)`,
        row.id, row.adrId, row.outcome, row.reason, row.decidedBy, row.decidedAt,
      );
    },

    async listAdrDecisions(adrId: string): Promise<AdrDecisionRow[]> {
      const rows = await db.all<AdrDecisionDbRow>(
        `SELECT * FROM event_adr_decisions WHERE adr_id = ? ORDER BY decided_at ASC, id ASC`,
        adrId,
      );
      return rows.map((r) => ({
        id: r.id,
        adrId: r.adr_id,
        outcome: r.outcome as "approved" | "returned",
        reason: r.reason,
        decidedBy: r.decided_by,
        decidedAt: r.decided_at,
      }));
    },

    async nextAdrRev(adrId: string): Promise<number> {
      const r = await db.first<{ m: number | null }>(`SELECT MAX(rev) AS m FROM event_adr_revisions WHERE adr_id = ?`, adrId);
      return (r?.m ?? 0) + 1;
    },

    async getEventApps(eventId: common.EventId): Promise<EventAppsRow | null> {
      const r = await db.first<EventAppsDbRow>(`SELECT * FROM event_event_apps WHERE event_id = ?`, eventId);
      return r
        ? { eventId: r.event_id, apps: parseApps(r.apps), updatedBy: r.updated_by, updatedAt: r.updated_at }
        : null;
    },

    async putEventApps(row: EventAppsRow): Promise<void> {
      await db.run(
        `INSERT INTO event_event_apps (event_id, apps, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(event_id) DO UPDATE SET apps = excluded.apps, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        row.eventId, JSON.stringify(row.apps), row.updatedBy, row.updatedAt,
      );
    },
  } satisfies EventRepo;
}
