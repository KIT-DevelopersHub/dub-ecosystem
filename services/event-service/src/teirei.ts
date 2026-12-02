// 定例 Meeting アプリ (/events/:id/teirei): イベントの中の定例と、その回 (第N回)。
// どのイベントの定例かは行の event_id で絞る。そのイベントを呼び手が読めるかは app.ts が EventService で
// 確かめてから来る (無い・別 org のイベントは 404)。回の中身は @dub/types teirei.SessionContent の JSON 1 本。
// 次の回は一番新しい回を teirei.nextSessionContent でコピーして作る (番号 +1・日付は次の定例の曜日)。
import type { D1Database } from "@cloudflare/workers-types";
import { errors } from "@dub/errors";
import { teirei } from "@dub/types";

export interface TeireiDeps {
  db: D1Database;
  orgId: string;
  now: () => string;
  newId: (prefix: "tmtg" | "tses") => string;
}

interface MeetingRow {
  id: string;
  org_id: string;
  event_id: string;
  title: string;
  weekday: number;
  start_time: string;
  location: string;
  url: string;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  latest_id: string | null;
  latest_number: number | null;
  latest_date: string | null;
  session_count: number;
}

interface SessionRow {
  id: string;
  org_id: string;
  meeting_id: string;
  event_id: string;
  number: number;
  date: string;
  content: string;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const MEETING_SELECT = `
SELECT m.*,
  (SELECT COUNT(*) FROM event_teirei_sessions s WHERE s.meeting_id = m.id) AS session_count,
  (SELECT s.id FROM event_teirei_sessions s WHERE s.meeting_id = m.id ORDER BY s.number DESC LIMIT 1) AS latest_id,
  (SELECT s.number FROM event_teirei_sessions s WHERE s.meeting_id = m.id ORDER BY s.number DESC LIMIT 1) AS latest_number,
  (SELECT s.date FROM event_teirei_sessions s WHERE s.meeting_id = m.id ORDER BY s.number DESC LIMIT 1) AS latest_date
FROM event_teirei_meetings m`;

function toMeeting(r: MeetingRow): teirei.Meeting {
  return {
    id: r.id,
    eventId: r.event_id,
    title: r.title,
    weekday: r.weekday,
    startTime: r.start_time,
    location: r.location,
    url: r.url,
    version: r.version,
    latestSession: r.latest_id && r.latest_number !== null && r.latest_date ? { id: r.latest_id, number: r.latest_number, date: r.latest_date } : null,
    sessionCount: r.session_count,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function parseContent(raw: string): teirei.SessionContent {
  try {
    const parsed = teirei.parseSessionContent(JSON.parse(raw));
    if (parsed.ok) return parsed.value;
  } catch {
    // 壊れた行は空の中身で返す (画面を落とさない)。
  }
  return { sections: [], attendees: [], decisions: [], homework: [], carriedHomework: [] };
}

function toSession(r: SessionRow): teirei.MeetingSession {
  return {
    id: r.id,
    meetingId: r.meeting_id,
    eventId: r.event_id,
    number: r.number,
    date: r.date,
    content: parseContent(r.content),
    version: r.version,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function orThrow<T>(r: teirei.ParseResult<T>): T {
  if (!r.ok) throw errors.validationFailed(r.errors.map((e) => ({ field: e.field, reason: e.reason })));
  return r.value;
}

export class Teirei {
  constructor(private readonly deps: TeireiDeps) {}

  private async loadMeeting(eventId: string, id: string): Promise<MeetingRow> {
    const row = await this.deps.db
      .prepare(`${MEETING_SELECT} WHERE m.id = ? AND m.org_id = ? AND m.event_id = ?`)
      .bind(id, this.deps.orgId, eventId)
      .first<MeetingRow>();
    if (!row) throw errors.notFound("teirei_meeting", id);
    return row;
  }

  private async loadSession(meetingId: string, id: string): Promise<SessionRow> {
    const row = await this.deps.db
      .prepare("SELECT * FROM event_teirei_sessions WHERE id = ? AND org_id = ? AND meeting_id = ?")
      .bind(id, this.deps.orgId, meetingId)
      .first<SessionRow>();
    if (!row) throw errors.notFound("teirei_session", id);
    return row;
  }

  async list(eventId: string): Promise<teirei.ListMeetingsResponse> {
    const res = await this.deps.db
      .prepare(`${MEETING_SELECT} WHERE m.org_id = ? AND m.event_id = ? ORDER BY m.created_at ASC, m.id ASC`)
      .bind(this.deps.orgId, eventId)
      .all<MeetingRow>();
    return { items: (res.results ?? []).map(toMeeting) };
  }

  private insertSession(s: teirei.MeetingSession) {
    return this.deps.db
      .prepare(
        "INSERT INTO event_teirei_sessions (id, org_id, meeting_id, event_id, number, date, content, version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(s.id, this.deps.orgId, s.meetingId, s.eventId, s.number, s.date, JSON.stringify(s.content), s.version, s.createdBy, s.createdAt, s.updatedAt);
  }

  async create(eventId: string, body: unknown, userId: string): Promise<teirei.CreateMeetingResponse> {
    const v = orThrow(teirei.parseCreateMeeting(body));
    const now = this.deps.now();
    const id = this.deps.newId("tmtg");
    const session: teirei.MeetingSession = {
      id: this.deps.newId("tses"),
      meetingId: id,
      eventId,
      number: v.firstNumber,
      date: v.firstDate,
      content: teirei.defaultContent(),
      version: 1,
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.db.batch([
      this.deps.db
        .prepare(
          "INSERT INTO event_teirei_meetings (id, org_id, event_id, title, weekday, start_time, location, url, version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
        )
        .bind(id, this.deps.orgId, eventId, v.title, v.weekday, v.startTime, v.location, v.url, userId, now, now),
      this.insertSession(session),
    ]);
    return { meeting: toMeeting(await this.loadMeeting(eventId, id)), session };
  }

  async update(eventId: string, id: string, body: unknown): Promise<teirei.Meeting> {
    const v = orThrow(teirei.parseMeetingSettings(body));
    const expected = (body as { expectedVersion?: unknown } | null)?.expectedVersion;
    if (typeof expected !== "number") throw errors.validationFailed([{ field: "expectedVersion", reason: "required" }]);
    await this.loadMeeting(eventId, id);
    const res = await this.deps.db
      .prepare(
        "UPDATE event_teirei_meetings SET title = ?, weekday = ?, start_time = ?, location = ?, url = ?, version = version + 1, updated_at = ? WHERE id = ? AND org_id = ? AND event_id = ? AND version = ?",
      )
      .bind(v.title, v.weekday, v.startTime, v.location, v.url, this.deps.now(), id, this.deps.orgId, eventId, expected)
      .run();
    if (!res.meta?.changes) throw errors.conflict("teirei_meeting_version_conflict");
    return toMeeting(await this.loadMeeting(eventId, id));
  }

  async remove(eventId: string, id: string): Promise<void> {
    await this.loadMeeting(eventId, id);
    await this.deps.db.batch([
      this.deps.db.prepare("DELETE FROM event_teirei_sessions WHERE meeting_id = ? AND org_id = ?").bind(id, this.deps.orgId),
      this.deps.db.prepare("DELETE FROM event_teirei_meetings WHERE id = ? AND org_id = ? AND event_id = ?").bind(id, this.deps.orgId, eventId),
    ]);
  }

  async listSessions(eventId: string, meetingId: string): Promise<teirei.ListSessionsResponse> {
    await this.loadMeeting(eventId, meetingId);
    const res = await this.deps.db
      .prepare("SELECT * FROM event_teirei_sessions WHERE meeting_id = ? AND org_id = ? ORDER BY number DESC")
      .bind(meetingId, this.deps.orgId)
      .all<SessionRow>();
    return { items: (res.results ?? []).map(toSession) };
  }

  /** 一番新しい回をコピーして次の回を作る。回がまだ無ければ既定のアジェンダで第 1 回。 */
  async createNext(eventId: string, meetingId: string, body: unknown, userId: string): Promise<teirei.MeetingSession> {
    const m = await this.loadMeeting(eventId, meetingId);
    const date = (body as teirei.CreateNextSessionRequest | null)?.date;
    if (date !== undefined && !teirei.isIsoDate(date)) throw errors.validationFailed([{ field: "date", reason: "invalid" }]);
    const latest = m.latest_id ? toSession(await this.loadSession(meetingId, m.latest_id)) : null;
    const now = this.deps.now();
    const session: teirei.MeetingSession = {
      id: this.deps.newId("tses"),
      meetingId,
      eventId,
      number: latest ? latest.number + 1 : 1,
      date: date ?? (latest ? teirei.nextMeetingDate(latest.date, m.weekday) : now.slice(0, 10)),
      content: latest ? teirei.nextSessionContent(latest) : teirei.defaultContent(),
      version: 1,
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.insertSession(session).run();
    } catch (err) {
      // 2 人が同時に「次の回」を押した: 番号 (meeting_id, number) の一意制約。
      if (String(err).includes("UNIQUE")) throw errors.conflict("teirei_session_number_taken");
      throw err;
    }
    return session;
  }

  async updateSession(eventId: string, meetingId: string, id: string, body: unknown): Promise<teirei.MeetingSession> {
    const v = orThrow(teirei.parseUpdateSession(body));
    await this.loadMeeting(eventId, meetingId);
    await this.loadSession(meetingId, id);
    const res = await this.deps.db
      .prepare("UPDATE event_teirei_sessions SET date = ?, content = ?, version = version + 1, updated_at = ? WHERE id = ? AND org_id = ? AND meeting_id = ? AND version = ?")
      .bind(v.date, JSON.stringify(v.content), this.deps.now(), id, this.deps.orgId, meetingId, v.expectedVersion)
      .run();
    if (!res.meta?.changes) throw errors.conflict("teirei_session_version_conflict");
    return toSession(await this.loadSession(meetingId, id));
  }

  async removeSession(eventId: string, meetingId: string, id: string): Promise<void> {
    await this.loadMeeting(eventId, meetingId);
    await this.loadSession(meetingId, id);
    await this.deps.db.prepare("DELETE FROM event_teirei_sessions WHERE id = ? AND org_id = ? AND meeting_id = ?").bind(id, this.deps.orgId, meetingId).run();
  }
}
