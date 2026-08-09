// event-service data access (event_* namespace). Optimistic lock via version CAS.
import type { DbClient } from "@dub/db";
import type { event } from "@dub/types";

export interface EventListFilter {
  phase?: event.EventPhase;
  startsAfter?: string;
  includeArchived?: boolean;
  limit: number;
  cursor?: string;
}

export interface EventRepo {
  getEvent(id: string): Promise<event.DubEvent | null>;
  listEvents(f: EventListFilter): Promise<{ items: event.DubEvent[]; nextCursor: string | null }>;
  insertEvent(e: event.DubEvent): Promise<void>;
  updateEvent(id: string, fields: Partial<event.DubEvent>, expectedVersion: number): Promise<event.DubEvent | "conflict" | null>;

  listActions(eventId: string, includeArchived: boolean, limit: number, cursor?: string): Promise<{ items: event.DubAction[]; nextCursor: string | null }>;
  getAction(id: string): Promise<event.DubAction | null>;
  insertAction(a: event.DubAction): Promise<void>;
  updateAction(id: string, fields: Partial<event.DubAction>, expectedVersion: number): Promise<event.DubAction | "conflict" | null>;
}

interface EventRow {
  id: string; org_id: string; title: string; description: string | null; phase: string;
  starts_at: string | null; ends_at: string | null; version: number; archived_at: string | null;
  created_at: string; updated_at: string;
}
interface ActionRow {
  id: string; event_id: string; kind: string; title: string; sort_order: number;
  version: number; archived_at: string | null; created_at: string; updated_at: string;
}

const toEvent = (r: EventRow): event.DubEvent => ({
  id: r.id, orgId: r.org_id, title: r.title, description: r.description, phase: r.phase as event.EventPhase,
  startsAt: r.starts_at, endsAt: r.ends_at, archivedAt: r.archived_at, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at,
});
const toAction = (r: ActionRow): event.DubAction => ({
  id: r.id, eventId: r.event_id, kind: r.kind, title: r.title, sortOrder: r.sort_order,
  archivedAt: r.archived_at, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at,
});

export function createD1EventRepo(db: DbClient): EventRepo {
  const repo: EventRepo = {
    async getEvent(id) {
      const r = await db.first<EventRow>("SELECT * FROM event_events WHERE id = ?", id);
      return r ? toEvent(r) : null;
    },
    async listEvents(f) {
      const where: string[] = [];
      const binds: unknown[] = [];
      if (!f.includeArchived) where.push("archived_at IS NULL");
      if (f.phase) { where.push("phase = ?"); binds.push(f.phase); }
      if (f.startsAfter) { where.push("starts_at > ?"); binds.push(f.startsAfter); }
      if (f.cursor) { where.push("id > ?"); binds.push(f.cursor); }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      binds.push(f.limit + 1);
      const rows = await db.all<EventRow>(`SELECT * FROM event_events ${clause} ORDER BY id LIMIT ?`, ...binds);
      const items = rows.slice(0, f.limit).map(toEvent);
      return { items, nextCursor: rows.length > f.limit ? (rows[f.limit]?.id ?? null) : null };
    },
    async insertEvent(e) {
      await db.run(
        "INSERT INTO event_events (id, org_id, title, description, phase, starts_at, ends_at, version, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        e.id, e.orgId, e.title, e.description, e.phase, e.startsAt, e.endsAt, e.version, e.archivedAt, e.createdAt, e.updatedAt,
      );
    },
    async updateEvent(id, fields, expectedVersion) {
      const cur = await this.getEvent(id);
      if (!cur) return null;
      const next: event.DubEvent = { ...cur, ...fields, version: cur.version + 1 };
      const res = await db.run(
        "UPDATE event_events SET title = ?, description = ?, phase = ?, starts_at = ?, ends_at = ?, archived_at = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?",
        next.title, next.description, next.phase, next.startsAt, next.endsAt, next.archivedAt, next.version, next.updatedAt, id, expectedVersion,
      );
      if (res.meta.changes === 0) return "conflict";
      return next;
    },
    async listActions(eventId, includeArchived, limit, cursor) {
      const where = ["event_id = ?"];
      const binds: unknown[] = [eventId];
      if (!includeArchived) where.push("archived_at IS NULL");
      if (cursor) { where.push("id > ?"); binds.push(cursor); }
      binds.push(limit + 1);
      const rows = await db.all<ActionRow>(`SELECT * FROM event_actions WHERE ${where.join(" AND ")} ORDER BY id LIMIT ?`, ...binds);
      const items = rows.slice(0, limit).map(toAction);
      return { items, nextCursor: rows.length > limit ? (rows[limit]?.id ?? null) : null };
    },
    async getAction(id) {
      const r = await db.first<ActionRow>("SELECT * FROM event_actions WHERE id = ?", id);
      return r ? toAction(r) : null;
    },
    async insertAction(a) {
      await db.run(
        "INSERT INTO event_actions (id, event_id, kind, title, sort_order, version, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        a.id, a.eventId, a.kind, a.title, a.sortOrder, a.version, a.archivedAt, a.createdAt, a.updatedAt,
      );
    },
    async updateAction(id, fields, expectedVersion) {
      const cur = await this.getAction(id);
      if (!cur) return null;
      const next: event.DubAction = { ...cur, ...fields, version: cur.version + 1 };
      const res = await db.run(
        "UPDATE event_actions SET kind = ?, title = ?, sort_order = ?, archived_at = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?",
        next.kind, next.title, next.sortOrder, next.archivedAt, next.version, next.updatedAt, id, expectedVersion,
      );
      if (res.meta.changes === 0) return "conflict";
      return next;
    },
  };
  return repo;
}
