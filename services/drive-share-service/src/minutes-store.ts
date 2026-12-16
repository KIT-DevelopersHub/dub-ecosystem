// Persistence for the Meet 議事録 (driveshare/0010): transcript / Gemini-note text per occurrence ×
// conference. D1 in production, in-memory for unit tests (same observable semantics).
import type { DbClient } from "@dub/db";

export type MinutesKind = "transcript" | "notes";
export type MinutesStatus = "pending" | "done" | "none" | "no_conference" | "gave_up";

export interface MinutesRow {
  meetingId: string;
  /** JST date of the occurrence. */
  occurrenceDate: string;
  /** "conferenceRecords/{id}"; "" = ledger row of an occurrence with no conference found. */
  conferenceRecord: string;
  kind: MinutesKind;
  text: string;
  docsDocumentId: string | null;
  status: MinutesStatus;
  attempts: number;
  fetchedAt: string;
}

export interface MinutesStore {
  put(row: MinutesRow): Promise<void>;
  /** Every row of one meeting (all occurrences). */
  listForMeeting(meetingId: string): Promise<MinutesRow[]>;
  /** Every row with occurrenceDate in [from, to] (the ingest's ledger; text included). */
  listRange(from: string, to: string): Promise<MinutesRow[]>;
}

interface Db {
  meeting_id: string;
  occurrence_date: string;
  conference_record: string;
  kind: string;
  text: string;
  docs_document_id: string | null;
  status: string;
  attempts: number;
  fetched_at: string;
}
const toRow = (r: Db): MinutesRow => ({
  meetingId: r.meeting_id,
  occurrenceDate: r.occurrence_date,
  conferenceRecord: r.conference_record,
  kind: r.kind as MinutesKind,
  text: r.text,
  docsDocumentId: r.docs_document_id,
  status: r.status as MinutesStatus,
  attempts: Number(r.attempts),
  fetchedAt: r.fetched_at,
});

export function createD1MinutesStore(db: DbClient): MinutesStore {
  return {
    async put(r) {
      await db.run(
        `INSERT OR REPLACE INTO driveshare_meeting_minutes
           (meeting_id, occurrence_date, conference_record, kind, text, docs_document_id, status, attempts, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.meetingId, r.occurrenceDate, r.conferenceRecord, r.kind, r.text, r.docsDocumentId, r.status, r.attempts, r.fetchedAt,
      );
    },
    async listForMeeting(meetingId) {
      const rows = await db.all<Db>(
        `SELECT * FROM driveshare_meeting_minutes WHERE meeting_id = ? ORDER BY occurrence_date DESC, conference_record, kind`,
        meetingId,
      );
      return rows.map(toRow);
    },
    async listRange(from, to) {
      // The ledger needs status / attempts / time only: leave the (large) text out.
      const rows = await db.all<Db>(
        `SELECT meeting_id, occurrence_date, conference_record, kind, '' AS text, docs_document_id, status, attempts, fetched_at
           FROM driveshare_meeting_minutes WHERE occurrence_date >= ? AND occurrence_date <= ?`,
        from, to,
      );
      return rows.map(toRow);
    },
  };
}

export function createInMemoryMinutesStore(): MinutesStore & { rows: Map<string, MinutesRow> } {
  const rows = new Map<string, MinutesRow>();
  const key = (r: MinutesRow) => `${r.meetingId}|${r.occurrenceDate}|${r.conferenceRecord}|${r.kind}`;
  return {
    rows,
    async put(r) {
      rows.set(key(r), { ...r });
    },
    async listForMeeting(meetingId) {
      return [...rows.values()].filter((r) => r.meetingId === meetingId).sort((a, b) => b.occurrenceDate.localeCompare(a.occurrenceDate) || a.conferenceRecord.localeCompare(b.conferenceRecord));
    },
    async listRange(from, to) {
      return [...rows.values()].filter((r) => r.occurrenceDate >= from && r.occurrenceDate <= to).map((r) => ({ ...r, text: "" }));
    },
  };
}
