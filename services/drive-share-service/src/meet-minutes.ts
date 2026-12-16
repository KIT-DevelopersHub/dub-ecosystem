// カレンダー > ミーティング: the 議事録 of a Meet, read after the conference.
//
// Separate from the attendance ingest (meet-ingest.ts), which stays 定例-only: this phase covers
// EVERY ended Meeting that has a Meet. Per occurrence it finds the conference(s), then for each one
// reads the transcript (entries first -> "speaker：line"; only when the entries are empty does it
// read the transcript's Doc through files.export text/plain) and the Gemini notes (their Doc).
// Google drops transcript entries 30 days after the meeting, so a row that is not final yet
// (`pending`) is retried by every hourly MeetingSyncDO run until it is read.
// The text goes to D1 (driveshare_meeting_minutes) only; nothing is shared on Drive.
import { errors } from "@dub/errors";
import { meeting } from "@dub/types";
import type { DocsClient } from "./docs-client";
import { meetingCodeOf } from "./google/calendar-client";
import type { MeetArtifact, MeetRecordsClient, MeetTranscriptEntry } from "./google/meet-records-client";
import { jstDate } from "./meeting-rules";
import type { MeetingRow, MeetingStore } from "./meetings-store";
import type { MinutesKind, MinutesRow, MinutesStatus, MinutesStore } from "./minutes-store";
import { meetingRoleIds, type RoleMembership } from "./role-membership";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Entries are gone 30 days after the meeting; stay inside it. */
export const MINUTES_RETENTION_DAYS = 29;
/** Read an occurrence this long after its scheduled end (the transcript is written after the call). */
const SETTLE_MS = 10 * MINUTE;
/** "no conference / no artifact" is looked at again until this long after the end (they appear late). */
const NONE_UNTIL_MS = 6 * 60 * MINUTE;
/** A row still not final after this many reads is given up (about a week of hourly runs). */
const MAX_ATTEMPTS = 170;
/** Conferences that started this early before the occurrence still count (early start). */
const EARLY_START_MS = 60 * MINUTE;
/** Keep one row's text bounded (D1 row limit 2 MB; 日本語 3 bytes/char). */
const MAX_TEXT = 300_000;
const ENDED = new Set(["ENDED", "FILE_GENERATED"]);

class BudgetExhausted extends Error {}

export interface MinutesIngestDeps {
  meetings: MeetingStore;
  store: MinutesStore;
  client: MeetRecordsClient;
  docs: DocsClient;
  orgId: string;
  now: () => string;
}

export interface MinutesIngestOptions {
  /** Max Google calls this run. */
  budget: number;
  /** Epoch ms deadline. */
  deadline?: number;
}

export interface MinutesIngestResult {
  occurrences: number;
  /** false = the budget / deadline ran out: the caller continues soon. */
  complete: boolean;
}

/** Speaker-labelled text: "名前：発言". Lines of the same speaker in a row are joined. */
export function formatTranscript(entries: readonly MeetTranscriptEntry[], nameOf: (participant: string | null) => string): string {
  const out: string[] = [];
  let last: string | null | undefined;
  for (const e of [...entries].sort((a, b) => (a.startTime ?? "").localeCompare(b.startTime ?? ""))) {
    const text = e.text.trim();
    if (!text) continue;
    if (out.length > 0 && e.participant === last) out[out.length - 1] += ` ${text}`;
    else out.push(`${nameOf(e.participant)}：${text}`);
    last = e.participant;
  }
  return out.join("\n");
}

interface Candidate {
  m: MeetingRow;
  code: string;
  date: string;
  startMs: number;
  endMs: number;
  rows: MinutesRow[];
}

function needsRead(rows: readonly MinutesRow[], endMs: number): boolean {
  if (rows.length === 0) return true;
  if (rows.some((r) => r.status === "pending")) return true;
  return rows.some((r) => (r.status === "none" || r.status === "no_conference") && Date.parse(r.fetchedAt) < endMs + NONE_UNTIL_MS);
}

/** The occurrences to read now, oldest first (their entries expire first). */
export async function minutesCandidates(deps: Pick<MinutesIngestDeps, "meetings" | "store" | "orgId">, nowMs: number): Promise<Candidate[]> {
  const from = jstDate(new Date(nowMs - MINUTES_RETENTION_DAYS * DAY).toISOString());
  const to = jstDate(new Date(nowMs).toISOString());
  const ledger = new Map<string, MinutesRow[]>();
  for (const r of await deps.store.listRange(from, to)) {
    const k = `${r.meetingId}|${r.occurrenceDate}`;
    ledger.set(k, [...(ledger.get(k) ?? []), r]);
  }
  const out: Candidate[] = [];
  for (const m of await deps.meetings.listMeetings(deps.orgId)) {
    if (!m.meetUrl) continue;
    const code = meetingCodeOf(m.meetUrl);
    if (!code) continue;
    for (const o of meeting.occurrenceStarts(m, from, to)) {
      const startMs = Date.parse(o.startsAt);
      const endMs = startMs + m.durationMinutes * MINUTE;
      if (endMs + SETTLE_MS > nowMs) continue;
      const rows = ledger.get(`${m.id}|${o.date}`) ?? [];
      if (!needsRead(rows, endMs)) continue;
      out.push({ m, code, date: o.date, startMs, endMs, rows });
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

export async function runMinutesIngest(deps: MinutesIngestDeps, opts: MinutesIngestOptions): Promise<MinutesIngestResult> {
  const nowIso = deps.now();
  const nowMs = Date.parse(nowIso);
  let left = opts.budget;
  const call = async <T>(f: () => Promise<T>): Promise<T> => {
    if (left <= 0 || (opts.deadline !== undefined && Date.now() > opts.deadline)) throw new BudgetExhausted();
    left--;
    return f();
  };
  const result: MinutesIngestResult = { occurrences: 0, complete: true };

  for (const c of await minutesCandidates(deps, nowMs)) {
    const prior = (conf: string, kind: MinutesKind) => c.rows.find((r) => r.conferenceRecord === conf && r.kind === kind);
    const save = async (conf: string, kind: MinutesKind, status: MinutesStatus, text = "", docId: string | null = null) => {
      const attempts = (prior(conf, kind)?.attempts ?? 0) + 1;
      await deps.store.put({
        meetingId: c.m.id,
        occurrenceDate: c.date,
        conferenceRecord: conf,
        kind,
        text: text.slice(0, MAX_TEXT),
        docsDocumentId: docId,
        status: status === "pending" && attempts >= MAX_ATTEMPTS ? "gave_up" : status,
        attempts,
        fetchedAt: nowIso,
      });
    };
    try {
      const conferences = await call(() =>
        deps.client.listConferences(c.code, new Date(c.startMs - EARLY_START_MS).toISOString(), new Date(c.endMs).toISOString()),
      );
      if (conferences.length === 0) {
        await save("", "transcript", "no_conference");
        result.occurrences++;
        continue;
      }
      for (const conf of conferences) {
        if (prior(conf.name, "transcript")?.status !== "done") await readTranscript(deps, call, conf.name, save);
        if (prior(conf.name, "notes")?.status !== "done") await readNotes(deps, call, conf.name, save);
      }
      await save("", "transcript", "done"); // the occurrence's own ledger row: its conferences were listed
      result.occurrences++;
    } catch (err) {
      if (err instanceof BudgetExhausted) {
        result.complete = false;
        break;
      }
      const message = err instanceof Error ? err.message : String(err);
      console.warn(JSON.stringify({ service: "drive-share-service", event: "meet_minutes_failed", meetingId: c.m.id, date: c.date, message }));
      await save("", "transcript", "pending");
    }
  }
  return result;
}

type Save = (conf: string, kind: MinutesKind, status: MinutesStatus, text?: string, docId?: string | null) => Promise<void>;
type Call = <T>(f: () => Promise<T>) => Promise<T>;

async function readTranscript(deps: MinutesIngestDeps, call: Call, conf: string, save: Save): Promise<void> {
  const transcripts = await call(() => deps.client.listTranscripts(conf));
  if (transcripts.length === 0) return save(conf, "transcript", "none");
  let names: Map<string, string> | null = null;
  const nameOf = (p: string | null): string => (p ? names?.get(p) : undefined) ?? "（不明）";
  const parts: string[] = [];
  let pending = false;
  let docId: string | null = null;
  for (const t of transcripts) {
    const entries = await call(() => deps.client.listTranscriptEntries(t.name));
    const ended = t.state !== null && ENDED.has(t.state);
    if (entries.length > 0) {
      names ??= new Map((await call(() => deps.client.listParticipants(conf))).map((p) => [p.name, p.displayName]));
      parts.push(formatTranscript(entries, nameOf));
      docId ??= t.docId;
      if (!ended) pending = true; // partial: the call is still going / the entries are not final
      continue;
    }
    // Entries empty (gone, or not there yet): the saved Doc is the fallback, once it exists.
    if (ended && t.docId) {
      const text = (await call(() => deps.docs.exportText(t.docId!))).trim();
      if (text) {
        parts.push(text);
        docId ??= t.docId;
        continue;
      }
    }
    pending = true;
  }
  const text = parts.join("\n\n");
  await save(conf, "transcript", pending ? "pending" : text ? "done" : "none", text, docId);
}

async function readNotes(deps: MinutesIngestDeps, call: Call, conf: string, save: Save): Promise<void> {
  const notes: MeetArtifact[] = await call(() => deps.client.listSmartNotes(conf));
  if (notes.length === 0) return save(conf, "notes", "none");
  const parts: string[] = [];
  let pending = false;
  let docId: string | null = null;
  for (const n of notes) {
    if (n.state !== null && ENDED.has(n.state) && n.docId) {
      const text = (await call(() => deps.docs.exportText(n.docId!))).trim();
      if (text) {
        parts.push(text);
        docId ??= n.docId;
        continue;
      }
    }
    pending = true;
  }
  const text = parts.join("\n\n");
  await save(conf, "notes", pending ? "pending" : text ? "done" : "none", text, docId);
}

// ---------------------------------------------------------------------------
// GET /meetings/:id/minutes
// ---------------------------------------------------------------------------

export interface MinutesService {
  /** `editor`: the caller holds calendar:meetings_edit (admins do), decided by the caller's route. */
  list(userId: string, meetingId: string, opts: { editor: boolean }): Promise<meeting.ListMeetingMinutesResponse>;
}

export function createMinutesService(deps: { meetings: MeetingStore; store: MinutesStore; roster: RoleMembership; orgId: string }): MinutesService {
  return {
    async list(userId, meetingId, opts) {
      const m = await deps.meetings.getMeeting(deps.orgId, meetingId);
      if (!m) throw errors.notFound("meeting", meetingId);
      // The route is AUTHENTICATED (members hold no カレンダー key): the instance check is here —
      // the creator, an editor (admin), or someone the meeting invites.
      if (!opts.editor && m.createdBy !== userId) {
        const users = await deps.roster.listActiveUsers();
        const me = users.find((u) => u.id === userId);
        if (!me || !meeting.isInMeetingTargets({ id: me.id, roleIds: meetingRoleIds(me) }, m.targets)) {
          throw errors.forbidden("このミーティングの議事録を見る権限がありません。");
        }
      }
      const byConf = new Map<string, meeting.MeetingMinutesItem>();
      for (const r of await deps.store.listForMeeting(meetingId)) {
        if (r.conferenceRecord === "") continue; // ledger rows
        const k = `${r.occurrenceDate}|${r.conferenceRecord}`;
        const item = byConf.get(k) ?? { date: r.occurrenceDate, conferenceRecord: r.conferenceRecord, notes: null, transcript: null, pending: false };
        const text = r.text.trim() ? r.text : null;
        if (r.kind === "notes") item.notes = text;
        else item.transcript = text;
        if (r.status === "pending") item.pending = true;
        byConf.set(k, item);
      }
      // A conference with nothing to show and nothing coming is left out.
      const items = [...byConf.values()].filter((i) => i.notes !== null || i.transcript !== null || i.pending);
      items.sort((a, b) => b.date.localeCompare(a.date) || a.conferenceRecord.localeCompare(b.conferenceRecord));
      return { items };
    },
  };
}
