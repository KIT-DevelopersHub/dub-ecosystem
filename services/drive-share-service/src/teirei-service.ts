// 定例 Meeting (/meetings/teirei): カレンダー > ミーティング の繰り返しの定例を一覧にし、回 (JST の日付) ごとに
// Drive の「議事録」(ドキュメント)・「資料」(スライド) を作る・紐付ける。ファイルは Drive にだけあり、ここが持つのは
// 回 × 種類 → ファイル ID の対応と、定例ごとのテンプレート・置き場フォルダだけ (driveshare_teirei_*)。
//
// 共有: 作ったファイルは置き場フォルダの中に作るので、フォルダの共有 (Drive共有 でロールに共有) をそのまま受け継ぐ。
// 加えて定例の対象のロールには、既存の role-grants で「編集者」として共有する (メンバーの出入りは毎時の追従に乗る)。
// リンクで公開する設定は一切しない。URL を貼って紐付けたファイルは人のファイルなので共有を変えない。
import { errors } from "@dub/errors";
import type { DbClient } from "@dub/db";
import { meeting, teirei } from "@dub/types";
import type { DocsClient } from "./docs-client";
import type { MeetingsService } from "./meetings-service";
import type { RoleGrantsService } from "./role-grants-service";
import { meetingRoleIds, type RoleMembership } from "./role-membership";

interface DocRow {
  meeting_id: string;
  date: string;
  kind: teirei.DocKind;
  file_id: string;
  name: string;
  origin: teirei.DocOrigin;
  created_by: string;
  created_at: string;
}

interface SettingsRow {
  meeting_id: string;
  minutes_template_id: string | null;
  slides_template_id: string | null;
  folder_id: string | null;
}

export interface TeireiStore {
  listDocs(orgId: string): Promise<teirei.MeetingDoc[]>;
  getDoc(meetingId: string, date: string, kind: teirei.DocKind): Promise<teirei.MeetingDoc | null>;
  /** false = 既にその回 × 種類のファイルがある。 */
  insertDoc(orgId: string, d: teirei.MeetingDoc): Promise<boolean>;
  upsertDoc(orgId: string, d: teirei.MeetingDoc): Promise<void>;
  deleteDoc(meetingId: string, date: string, kind: teirei.DocKind): Promise<void>;
  listSettings(orgId: string): Promise<Map<string, teirei.TeireiSettings>>;
  putSettings(orgId: string, meetingId: string, s: teirei.TeireiSettings, userId: string, at: string): Promise<void>;
  listAgenda(meetingId: string, date: string): Promise<teirei.AgendaItem[]>;
  /** その回の議題を丸ごと置き換える (並びは items の順)。 */
  replaceAgenda(orgId: string, meetingId: string, date: string, items: teirei.AgendaItem[], userId: string, at: string): Promise<void>;
  /** ids のうち、別の回 (meetingId × date 以外) の議題として既に使われているもの。 */
  agendaIdsElsewhere(meetingId: string, date: string, ids: string[]): Promise<Set<string>>;
}

interface AgendaRow {
  id: string;
  title: string;
  minutes: number | null;
  slide_page_id: string | null;
  status: teirei.AgendaStatus;
}
const toAgenda = (r: AgendaRow): teirei.AgendaItem => ({ id: r.id, title: r.title, minutes: r.minutes, slidePageId: r.slide_page_id, status: r.status });

const toDoc = (r: DocRow): teirei.MeetingDoc => ({
  meetingId: r.meeting_id, date: r.date, kind: r.kind, fileId: r.file_id, name: r.name, origin: r.origin, createdBy: r.created_by, createdAt: r.created_at,
});

export function createD1TeireiStore(db: DbClient): TeireiStore {
  const insertSql =
    "INTO driveshare_teirei_docs (org_id, meeting_id, date, kind, file_id, name, origin, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
  const binds = (orgId: string, d: teirei.MeetingDoc) => [orgId, d.meetingId, d.date, d.kind, d.fileId, d.name, d.origin, d.createdBy, d.createdAt];
  return {
    async listDocs(orgId) {
      return (await db.all<DocRow>("SELECT * FROM driveshare_teirei_docs WHERE org_id = ?", orgId)).map(toDoc);
    },
    async getDoc(meetingId, date, kind) {
      const r = await db.first<DocRow>("SELECT * FROM driveshare_teirei_docs WHERE meeting_id = ? AND date = ? AND kind = ?", meetingId, date, kind);
      return r ? toDoc(r) : null;
    },
    async insertDoc(orgId, d) {
      const res = await db.run(`INSERT OR IGNORE ${insertSql}`, ...binds(orgId, d));
      return res.meta.changes > 0;
    },
    async upsertDoc(orgId, d) {
      await db.run(`INSERT OR REPLACE ${insertSql}`, ...binds(orgId, d));
    },
    async deleteDoc(meetingId, date, kind) {
      await db.run("DELETE FROM driveshare_teirei_docs WHERE meeting_id = ? AND date = ? AND kind = ?", meetingId, date, kind);
    },
    async listSettings(orgId) {
      const rows = await db.all<SettingsRow>("SELECT * FROM driveshare_teirei_settings WHERE org_id = ?", orgId);
      return new Map(rows.map((r) => [r.meeting_id, { minutesTemplateId: r.minutes_template_id, slidesTemplateId: r.slides_template_id, folderId: r.folder_id }]));
    },
    async putSettings(orgId, meetingId, s, userId, at) {
      await db.run(
        "INSERT OR REPLACE INTO driveshare_teirei_settings (org_id, meeting_id, minutes_template_id, slides_template_id, folder_id, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        orgId, meetingId, s.minutesTemplateId, s.slidesTemplateId, s.folderId, userId, at,
      );
    },
    async listAgenda(meetingId, date) {
      return (
        await db.all<AgendaRow>("SELECT id, title, minutes, slide_page_id, status FROM driveshare_teirei_agenda WHERE meeting_id = ? AND date = ? ORDER BY position", meetingId, date)
      ).map(toAgenda);
    },
    async agendaIdsElsewhere(meetingId, date, ids) {
      if (ids.length === 0) return new Set();
      const rows = await db.all<{ id: string }>(
        "SELECT id FROM driveshare_teirei_agenda WHERE id IN (SELECT value FROM json_each(?)) AND NOT (meeting_id = ? AND date = ?)",
        JSON.stringify(ids), meetingId, date,
      );
      return new Set(rows.map((r) => r.id));
    },
    async replaceAgenda(orgId, meetingId, date, items, userId, at) {
      // 1 回の batch (= 1 トランザクション) で消して入れ直す。作成者・作成時刻は同じ id なら引き継ぐ。
      await db.batch([
        {
          sql: "DELETE FROM driveshare_teirei_agenda WHERE meeting_id = ? AND date = ? AND id NOT IN (SELECT value FROM json_each(?))",
          binds: [meetingId, date, JSON.stringify(items.map((i) => i.id))],
        },
        ...items.map((i, position) => ({
          sql:
            "INSERT INTO driveshare_teirei_agenda (id, org_id, meeting_id, date, position, title, minutes, slide_page_id, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET position = excluded.position, title = excluded.title, minutes = excluded.minutes, slide_page_id = excluded.slide_page_id, status = excluded.status, updated_at = excluded.updated_at " +
            "WHERE driveshare_teirei_agenda.meeting_id = excluded.meeting_id AND driveshare_teirei_agenda.date = excluded.date",
          binds: [i.id, orgId, meetingId, date, position, i.title, i.minutes, i.slidePageId, i.status, userId, at, at],
        })),
      ]);
    },
  };
}

export function createInMemoryTeireiStore(): TeireiStore {
  const docs = new Map<string, teirei.MeetingDoc>();
  const settings = new Map<string, teirei.TeireiSettings>();
  const agenda = new Map<string, teirei.AgendaItem[]>();
  const k = (m: string, d: string, kind: string) => `${m}|${d}|${kind}`;
  return {
    async listDocs() {
      return [...docs.values()];
    },
    async getDoc(m, d, kind) {
      return docs.get(k(m, d, kind)) ?? null;
    },
    async insertDoc(_o, d) {
      if (docs.has(k(d.meetingId, d.date, d.kind))) return false;
      docs.set(k(d.meetingId, d.date, d.kind), d);
      return true;
    },
    async upsertDoc(_o, d) {
      docs.set(k(d.meetingId, d.date, d.kind), d);
    },
    async deleteDoc(m, d, kind) {
      docs.delete(k(m, d, kind));
    },
    async listSettings() {
      return new Map(settings);
    },
    async putSettings(_o, m, s) {
      settings.set(m, s);
    },
    async listAgenda(m, d) {
      return [...(agenda.get(`${m}|${d}`) ?? [])];
    },
    async agendaIdsElsewhere(m, d, ids) {
      const want = new Set(ids);
      const out = new Set<string>();
      for (const [key, list] of agenda) if (key !== `${m}|${d}`) for (const i of list) if (want.has(i.id)) out.add(i.id);
      return out;
    },
    async replaceAgenda(_o, m, d, items) {
      agenda.set(`${m}|${d}`, [...items]);
    },
  };
}

export interface TeireiDeps {
  store: TeireiStore;
  meetings: () => Promise<MeetingsService>;
  docs: () => Promise<DocsClient>;
  roleGrants: RoleGrantsService;
  /** 一覧で「対象の定例か」を引く (T-1232)。 */
  roster: RoleMembership;
  orgId: string;
  now: () => string;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

/** 一覧を見る人。editor (app:teirei:edit) は全部見える。それ以外は対象の定例だけ Meet・予定のリンクが出る。 */
export interface TeireiViewer {
  userId: string;
  editor: boolean;
}

export interface TeireiService {
  list(viewer: TeireiViewer): Promise<teirei.ListTeireiResponse>;
  create(meetingId: string, date: string, kind: string, body: unknown, userId: string): Promise<teirei.CreateDocResponse>;
  link(meetingId: string, date: string, kind: string, body: unknown, userId: string): Promise<teirei.MeetingDoc>;
  unlink(meetingId: string, date: string, kind: string): Promise<void>;
  updateSettings(meetingId: string, body: unknown, userId: string): Promise<teirei.TeireiSettings>;
  getAgenda(meetingId: string, date: string): Promise<teirei.AgendaResponse>;
  updateAgenda(meetingId: string, date: string, body: unknown, userId: string): Promise<teirei.AgendaResponse>;
}

const DAY_MS = 86_400_000;
const jstDate = (ms: number): string => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
const bad = (field: string, reason: string) => errors.validationFailed([{ field, reason }]);

type Recurring = meeting.Meeting & { recurrence: teirei.TeireiMeeting["recurrence"] };
const isRecurring = (m: meeting.Meeting): m is Recurring => m.recurrence !== "none";

export function createTeireiService(deps: TeireiDeps): TeireiService {
  const { store, orgId } = deps;
  const log = deps.log ?? ((event, fields) => console.log(JSON.stringify({ event, ...fields })));

  async function recurringMeetings(): Promise<{ items: Recurring[]; account: meeting.MeetingAccountState }> {
    const res = await (await deps.meetings()).list();
    return { items: res.items.filter(isRecurring), account: res.account };
  }

  async function findMeeting(meetingId: string): Promise<Recurring> {
    const m = (await recurringMeetings()).items.find((x) => x.id === meetingId);
    if (!m) throw errors.notFound("teirei_meeting", meetingId);
    return m;
  }

  function parseKey(date: string, kind: string): teirei.DocKind {
    if (!teirei.isIsoDate(date)) throw bad("date", "invalid");
    if (!teirei.isDocKind(kind)) throw bad("kind", "invalid");
    return kind;
  }

  function assertOccurrence(m: Recurring, date: string): void {
    if (meeting.occurrenceStarts(m, date, date).length === 0) throw bad("date", "not_an_occurrence");
  }

  /** 共有アカウントから見えるか・種類が合うかを確かめて返す。 */
  async function readFile(field: string, fileId: string, mimeType: string) {
    let f;
    try {
      f = await (await deps.docs()).getFile(fileId);
    } catch (err) {
      if (err instanceof Error && "status" in err && (err as { status: number }).status === 404) throw bad(field, "not_found");
      throw err;
    }
    if (f.mimeType !== mimeType) throw bad(field, "wrong_type");
    return f;
  }

  async function settingsOf(meetingId: string): Promise<teirei.TeireiSettings> {
    return (await store.listSettings(orgId)).get(meetingId) ?? teirei.EMPTY_SETTINGS;
  }

  /** 定例の対象のロールに、既存の role-grants で編集者として共有する。失敗しても作成は取り消さない。 */
  async function shareWithRoles(m: Recurring, fileId: string, userId: string): Promise<string[]> {
    const shared: string[] = [];
    for (const t of m.targets.filter((x) => x.kind === "role")) {
      try {
        await deps.roleGrants.apply(fileId, userId, t.id, "writer");
        shared.push(t.name);
      } catch (err) {
        log("teirei_share_failed", { meetingId: m.id, fileId, roleId: t.id, message: err instanceof Error ? err.message : String(err) });
      }
    }
    return shared;
  }

  return {
    async list(viewer) {
      const [{ items, account }, docs, settings] = await Promise.all([recurringMeetings(), store.listDocs(orgId), store.listSettings(orgId)]);
      // 対象外の member には、役だけが対象の定例の Meet・予定のリンクを出さない (T-1232)。editor は全部見える。
      const me = viewer.editor ? undefined : (await deps.roster.listActiveUsers()).find((u) => u.id === viewer.userId);
      const sees = (m: Recurring): boolean =>
        viewer.editor || m.createdBy === viewer.userId || (me !== undefined && meeting.isInMeetingTargets({ id: me.id, roleIds: meetingRoleIds(me) }, m.targets));
      const nowMs = Date.parse(deps.now());
      const from = jstDate(nowMs - teirei.OCCURRENCE_PAST_DAYS * DAY_MS);
      const to = jstDate(nowMs + teirei.OCCURRENCE_FUTURE_DAYS * DAY_MS);
      const out: teirei.TeireiMeeting[] = items.map((m) => {
        const mine = docs.filter((d) => d.meetingId === m.id);
        const byDate = new Map<string, teirei.TeireiOccurrence>();
        for (const o of meeting.occurrenceStarts(m, from, to)) byDate.set(o.date, { date: o.date, startsAt: o.startsAt, minutes: null, slides: null });
        for (const d of mine) {
          // 窓の外の回でもファイルがあれば出す (日付が回から外れた時は 0 時で出す)。
          const occ = byDate.get(d.date) ?? { date: d.date, startsAt: meeting.occurrenceStarts(m, d.date, d.date)[0]?.startsAt ?? `${d.date}T00:00:00+09:00`, minutes: null, slides: null };
          occ[d.kind] = d;
          byDate.set(d.date, occ);
        }
        return {
          id: m.id,
          title: m.title,
          recurrence: m.recurrence,
          startsAt: m.startsAt,
          durationMinutes: m.durationMinutes,
          until: m.until,
          targetName: m.targetName,
          meetUrl: sees(m) ? m.meetUrl : null,
          htmlLink: sees(m) ? m.htmlLink : null,
          settings: settings.get(m.id) ?? teirei.EMPTY_SETTINGS,
          occurrences: [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1)),
        };
      });
      return { items: out, account: { email: account.email } };
    },

    async create(meetingId, date, rawKind, body, userId) {
      const kind = parseKey(date, rawKind);
      const from = (body as { from?: unknown } | null)?.from;
      if (!teirei.isDocSource(from)) throw bad("from", "invalid");
      const m = await findMeeting(meetingId);
      assertOccurrence(m, date);
      if (await store.getDoc(meetingId, date, kind)) throw errors.conflict("teirei_doc_exists");
      const settings = await settingsOf(meetingId);
      const docs = await deps.docs();
      const name = teirei.docName(m.title, date, kind);
      let file;
      if (from === "previous") {
        const prev = teirei.previousDoc(
          (await store.listDocs(orgId)).filter((d) => d.meetingId === meetingId).map((d) => ({ date: d.date, startsAt: "", minutes: d.kind === "minutes" ? d : null, slides: d.kind === "slides" ? d : null })),
          date,
          kind,
        );
        if (!prev) throw bad("from", "no_previous");
        file = await docs.copyFile(prev.fileId, { name, folderId: settings.folderId });
      } else if (from === "template") {
        const templateId = kind === "minutes" ? settings.minutesTemplateId : settings.slidesTemplateId;
        if (!templateId) throw bad("from", "no_template");
        file = await docs.copyFile(templateId, { name, folderId: settings.folderId });
      } else {
        file = await docs.createFile({ name, mimeType: teirei.DOC_MIME[kind], folderId: settings.folderId });
      }
      const doc: teirei.MeetingDoc = { meetingId, date, kind, fileId: file.id, name: file.name, origin: from, createdBy: userId, createdAt: deps.now() };
      if (!(await store.insertDoc(orgId, doc))) {
        // 同時に作った人がいた: Drive に作ったファイルは残る (ゴミ箱に入れる権限は使わない)。
        log("teirei_doc_race", { meetingId, date, kind, orphanFileId: file.id });
        throw errors.conflict("teirei_doc_exists");
      }
      const sharedRoles = await shareWithRoles(m, file.id, userId);
      return { doc, sharedRoles };
    },

    async link(meetingId, date, rawKind, body, userId) {
      const kind = parseKey(date, rawKind);
      const url = (body as { url?: unknown } | null)?.url;
      const fileId = typeof url === "string" ? teirei.parseDriveFileId(url) : null;
      if (!fileId) throw bad("url", "invalid_url");
      const m = await findMeeting(meetingId);
      assertOccurrence(m, date);
      const f = await readFile("url", fileId, teirei.DOC_MIME[kind]);
      const doc: teirei.MeetingDoc = { meetingId, date, kind, fileId, name: f.name, origin: "linked", createdBy: userId, createdAt: deps.now() };
      await store.upsertDoc(orgId, doc);
      return doc;
    },

    async unlink(meetingId, date, rawKind) {
      const kind = parseKey(date, rawKind);
      await findMeeting(meetingId);
      await store.deleteDoc(meetingId, date, kind);
    },

    async updateSettings(meetingId, body, userId) {
      await findMeeting(meetingId);
      const b = (body ?? {}) as Record<string, unknown>;
      const read = async (field: keyof teirei.UpdateSettingsRequest, mimeType: string): Promise<string | null> => {
        const v = typeof b[field] === "string" ? (b[field] as string).trim() : "";
        if (!v) return null;
        const id = teirei.parseDriveFileId(v);
        if (!id) throw bad(field, "invalid_url");
        await readFile(field, id, mimeType);
        return id;
      };
      const s: teirei.TeireiSettings = {
        minutesTemplateId: await read("minutesTemplate", teirei.DOC_MIME.minutes),
        slidesTemplateId: await read("slidesTemplate", teirei.DOC_MIME.slides),
        folderId: await read("folder", teirei.FOLDER_MIME),
      };
      await store.putSettings(orgId, meetingId, s, userId, deps.now());
      return s;
    },

    async getAgenda(meetingId, date) {
      if (!teirei.isIsoDate(date)) throw bad("date", "invalid");
      assertOccurrence(await findMeeting(meetingId), date);
      return { meetingId, date, items: await store.listAgenda(meetingId, date) };
    },

    async updateAgenda(meetingId, date, body, userId) {
      if (!teirei.isIsoDate(date)) throw bad("date", "invalid");
      assertOccurrence(await findMeeting(meetingId), date);
      const raw = (body as { items?: unknown } | null)?.items;
      if (!Array.isArray(raw)) throw bad("items", "invalid");
      if (raw.length > teirei.AGENDA_MAX_ITEMS) throw bad("items", "too_many");
      const seen = new Set<string>();
      const items: teirei.AgendaItem[] = raw.map((r, i) => {
        const f = `items[${i}]`;
        const o = (r ?? {}) as Record<string, unknown>;
        const title = typeof o.title === "string" ? o.title.trim() : "";
        if (!title) throw bad(`${f}.title`, "required");
        if (title.length > teirei.AGENDA_TITLE_MAX) throw bad(`${f}.title`, "too_long");
        const minutes = o.minutes ?? null;
        if (minutes !== null && !(typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440)) throw bad(`${f}.minutes`, "invalid");
        const page = typeof o.slidePageId === "string" ? o.slidePageId.trim() : "";
        if (page && !/^[A-Za-z0-9_-]{1,200}$/.test(page)) throw bad(`${f}.slidePageId`, "invalid");
        const status = o.status ?? "todo";
        if (!teirei.isAgendaStatus(status)) throw bad(`${f}.status`, "invalid");
        const id = typeof o.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(o.id) ? o.id : `agd_${crypto.randomUUID()}`;
        if (seen.has(id)) throw bad(`${f}.id`, "duplicate");
        seen.add(id);
        return { id, title, minutes: minutes as number | null, slidePageId: page || null, status };
      });
      if (items.filter((x) => x.status === "doing").length > 1) throw bad("items", "multiple_doing");
      // 別の回で使われている id (回からコピーした議題など) は黙って捨てず、この回の新しい id を振って保存する。
      const elsewhere = await store.agendaIdsElsewhere(meetingId, date, items.map((x) => x.id));
      const saved = elsewhere.size === 0 ? items : items.map((x) => (elsewhere.has(x.id) ? { ...x, id: `agd_${crypto.randomUUID()}` } : x));
      await store.replaceAgenda(orgId, meetingId, date, saved, userId, deps.now());
      return { meetingId, date, items: saved };
    },
  };
}
