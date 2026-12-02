// 定例 Meeting アプリ (event-service /events/:id/teirei)。イベントの中のアプリで、定例 (毎週◯曜 何時・場所) は
// 開いているイベントに属し、その「回」(第N回・日付) ごとにアジェンダ・出欠・決まったこと・宿題を持つ。
// 次の回は前の回をコピーして作る (毎週のスライドのコピーの置き換え)。前の回の終わっていない宿題は「確認」として引き継ぐ。
// 入力の検査・次の回の作り方・発表モードのページ割りはここが SoT (サーバ・画面・demo が同じ関数を使う)。
import type { ISODate, ISODateTime, UserId } from "./common";

export const MEETING_TITLE_MAX = 80;
export const MEETING_TEXT_MAX = 500;
export const MEETING_NOTE_MAX = 2000;
export const MEETING_LOCATION_MAX = 200;
export const MEETING_SECTIONS_MAX = 30;
export const MEETING_ITEMS_MAX = 50;
export const MEETING_PEOPLE_MAX = 200;
export const MEETING_NUMBER_MAX = 9999;

export const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"] as const;

/** イベントの中のパス (api-gateway の /api/v1 を除いた形)。サーバのルートと画面が同じ関数を使う。 */
export function meetingsPath(eventId: string, meetingId?: string): string {
  const base = `/events/${encodeURIComponent(eventId)}/teirei`;
  return meetingId === undefined ? base : `${base}/${encodeURIComponent(meetingId)}`;
}

export function sessionsPath(eventId: string, meetingId: string, sessionId?: string): string {
  const base = `${meetingsPath(eventId, meetingId)}/sessions`;
  return sessionId === undefined ? base : `${base}/${encodeURIComponent(sessionId)}`;
}

// ---- 定例 (繰り返しの設定) ----

export interface MeetingSettings {
  title: string;
  /** 0=日 … 6=土。 */
  weekday: number;
  /** "HH:MM" (24 時間)。 */
  startTime: string;
  /** 場所 (教室名など)。無ければ ""。 */
  location: string;
  /** オンラインの URL (Meet など)。無ければ ""。 */
  url: string;
}

export interface MeetingSessionRef {
  id: string;
  number: number;
  date: ISODate;
}

export interface Meeting extends MeetingSettings {
  id: string;
  eventId: string;
  version: number;
  /** 一番新しい回 (まだ無ければ null)。 */
  latestSession: MeetingSessionRef | null;
  sessionCount: number;
  createdBy: UserId;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** GET /events/:id/teirei。 */
export interface ListMeetingsResponse {
  items: Meeting[];
}

/** POST /events/:id/teirei。最初の回も一緒に作る (途中から使い始める時は firstNumber を 17 などにする)。 */
export interface CreateMeetingRequest extends MeetingSettings {
  firstNumber: number;
  firstDate: ISODate;
}

export interface CreateMeetingResponse {
  meeting: Meeting;
  session: MeetingSession;
}

/** PUT /events/:id/teirei/:meetingId (楽観ロック)。 */
export interface UpdateMeetingRequest extends MeetingSettings {
  expectedVersion: number;
}

// ---- 回の中身 ----

export interface AgendaItem {
  id: string;
  text: string;
  /** 返答・補足 (要望への返答・報告の中身など)。無ければ ""。 */
  note: string;
}

export interface AgendaSection {
  id: string;
  title: string;
  /** 話す人 (「スポンサーチーム 吉岡」など)。無ければ ""。 */
  presenter: string;
  items: AgendaItem[];
  /** true = 次の回にも項目を残す (自己紹介の項目・チーム一覧など毎回同じもの)。false = 見出しだけ残す。 */
  keepItems: boolean;
}

export type AttendanceStatus = "unknown" | "present" | "late" | "absent";
export const ATTENDANCE_STATUSES: readonly AttendanceStatus[] = ["unknown", "present", "late", "absent"];
export const ATTENDANCE_LABELS: Readonly<Record<AttendanceStatus, string>> = { unknown: "未確認", present: "出席", late: "遅刻", absent: "欠席" };

export interface Attendee {
  id: string;
  name: string;
  status: AttendanceStatus;
}

export interface Decision {
  id: string;
  text: string;
}

export interface Homework {
  id: string;
  text: string;
  /** 担当 (名前・チーム)。無ければ ""。 */
  assignee: string;
  due: ISODate | null;
  done: boolean;
  /** 出た回 (引き継いだ宿題で「第◯回から」と出す)。この回で出たものは null。 */
  fromNumber: number | null;
}

export interface SessionContent {
  sections: AgendaSection[];
  attendees: Attendee[];
  decisions: Decision[];
  /** この回で出た宿題。 */
  homework: Homework[];
  /** 前の回までに出て終わっていない宿題 (この回で確認する)。 */
  carriedHomework: Homework[];
}

export interface MeetingSession {
  id: string;
  meetingId: string;
  eventId: string;
  number: number;
  date: ISODate;
  content: SessionContent;
  version: number;
  createdBy: UserId;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** GET /events/:id/teirei/:meetingId/sessions (新しい回が先)。 */
export interface ListSessionsResponse {
  items: MeetingSession[];
}

/** POST /events/:id/teirei/:meetingId/sessions = 一番新しい回をコピーして次の回を作る。date 省略 = 次の定例の曜日。 */
export interface CreateNextSessionRequest {
  date?: ISODate;
}

/** PUT /events/:id/teirei/:meetingId/sessions/:sessionId (楽観ロック)。 */
export interface UpdateSessionRequest {
  date: ISODate;
  content: SessionContent;
  expectedVersion: number;
}

// ---- 既定のアジェンダ (今の全体定例スライドの構成) ----

function seedSection(id: string, title: string, items: string[] = [], keepItems = false): AgendaSection {
  return { id, title, presenter: "", keepItems, items: items.map((text, i) => ({ id: `${id}_i${i + 1}`, text, note: "" })) };
}

/** 最初の回のアジェンダ。全体定例のスライド (新メンバー紹介 → 連絡事項 → ADR → 要望返答 → 各チームの進捗 …) を写したもの。 */
export function defaultContent(): SessionContent {
  return {
    sections: [
      seedSection("sec_intro", "新メンバー紹介", ["名前 (フルネーム)", "呼び名", "所属 (学部 / 学科)", "Dub での役割 (チーム / 主な役割)", "趣味・好きなこと"], true),
      seedSection("sec_notice", "連絡事項"),
      seedSection("sec_adr", "今週の ADR"),
      seedSection("sec_requests", "要望と返答"),
      seedSection("sec_teams", "各チームの進捗", ["スポンサー", "当日運営", "集客広報", "セッション", "会計", "ネットワーク", "開発"], true),
      seedSection("sec_quiz", "今週の質問"),
      seedSection("sec_mvp", "今週の MVP"),
      seedSection("sec_consult", "相談事項"),
      seedSection("sec_kaizen", "改善点募集"),
    ],
    attendees: [],
    decisions: [],
    homework: [],
    carriedHomework: [],
  };
}

// ---- 日付 ----

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isIsoDate(v: unknown): v is ISODate {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** その日付の曜日 (0=日)。 */
export function weekdayOf(date: ISODate): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** after より後で、最初に weekday になる日 (after が同じ曜日なら 1 週間後)。 */
export function nextMeetingDate(after: ISODate, weekday: number): ISODate {
  const d = new Date(`${after}T00:00:00Z`);
  const diff = ((weekday - d.getUTCDay() + 7) % 7) || 7;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

/** 「2026/11/30 (月) 20:00」。 */
export function formatSessionDate(date: ISODate, startTime?: string): string {
  const [y, m, d] = date.split("-");
  const base = `${y}/${m}/${d} (${WEEKDAY_LABELS[weekdayOf(date)]})`;
  return startTime ? `${base} ${startTime}` : base;
}

// ---- 次の回 ----

/** 前の回から次の回の中身を作る。見出し・話す人・出欠の名前はそのまま、毎回同じ項目 (keepItems) だけ残し、
 *  決まったこと・宿題は空にする。終わっていない宿題 (この回の分と、まだ終わらない引き継ぎ分) は carriedHomework に回す。 */
export function nextSessionContent(prev: { number: number; content: SessionContent }): SessionContent {
  const c = prev.content;
  const open = (h: Homework): boolean => !h.done;
  return {
    sections: c.sections.map((s) => ({
      ...s,
      items: s.keepItems ? s.items.map((i) => ({ ...i, note: "" })) : [],
    })),
    attendees: c.attendees.map((a) => ({ ...a, status: "unknown" as const })),
    decisions: [],
    homework: [],
    carriedHomework: [
      ...c.carriedHomework.filter(open),
      ...c.homework.filter(open).map((h) => ({ ...h, fromNumber: h.fromNumber ?? prev.number })),
    ],
  };
}

// ---- 発表モード ----

export type PresentationSlide =
  | { kind: "cover"; title: string; subtitle: string }
  | { kind: "agenda"; title: string; items: string[] }
  | { kind: "section"; title: string; presenter: string; items: AgendaItem[] }
  | { kind: "homeworkCheck"; title: string; items: Homework[] }
  | { kind: "wrapup"; title: string; decisions: Decision[]; homework: Homework[] };

/** 回の中身を発表用のページに割る: 表紙 → アジェンダ → セクションごと → 前回の宿題の確認 → 決まったこと・宿題。 */
export function presentationSlides(meeting: Pick<MeetingSettings, "title" | "startTime" | "location">, session: Pick<MeetingSession, "number" | "date" | "content">): PresentationSlide[] {
  const c = session.content;
  const where = meeting.location ? ` / ${meeting.location}` : "";
  const slides: PresentationSlide[] = [
    { kind: "cover", title: `第${session.number}回 ${meeting.title}`, subtitle: `${formatSessionDate(session.date, meeting.startTime)}${where}` },
  ];
  const agenda = c.sections.map((s) => s.title);
  if (c.carriedHomework.length > 0) agenda.push("前回の宿題の確認");
  if (agenda.length > 0) slides.push({ kind: "agenda", title: "アジェンダ", items: agenda });
  for (const s of c.sections) slides.push({ kind: "section", title: s.title, presenter: s.presenter, items: s.items });
  if (c.carriedHomework.length > 0) slides.push({ kind: "homeworkCheck", title: "前回の宿題の確認", items: c.carriedHomework });
  if (c.decisions.length > 0 || c.homework.length > 0) slides.push({ kind: "wrapup", title: "決まったこと・宿題", decisions: c.decisions, homework: c.homework });
  return slides;
}

// ---- 入力の検査 ----

export interface MeetingFieldError {
  field: string;
  reason: "required" | "too_long" | "too_many" | "invalid";
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: MeetingFieldError[] };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function text(errors: MeetingFieldError[], field: string, v: unknown, max: number, required = false): string {
  const s = str(v);
  if (required && !s) errors.push({ field, reason: "required" });
  else if (s.length > max) errors.push({ field, reason: "too_long" });
  return s;
}

function id(errors: MeetingFieldError[], field: string, v: unknown): string {
  const s = str(v);
  if (!s || s.length > 64) errors.push({ field, reason: "invalid" });
  return s;
}

function list(errors: MeetingFieldError[], field: string, v: unknown, max: number): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) {
    errors.push({ field, reason: "invalid" });
    return [];
  }
  if (v.length > max) errors.push({ field, reason: "too_many" });
  return v.slice(0, max);
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** 定例の設定を検査・正規化する。 */
export function parseMeetingSettings(body: unknown): ParseResult<MeetingSettings> {
  const b = rec(body);
  const errors: MeetingFieldError[] = [];
  const title = text(errors, "title", b.title, MEETING_TITLE_MAX, true);
  const weekday = typeof b.weekday === "number" && Number.isInteger(b.weekday) && b.weekday >= 0 && b.weekday <= 6 ? b.weekday : -1;
  if (weekday < 0) errors.push({ field: "weekday", reason: "invalid" });
  const startTime = str(b.startTime);
  if (!TIME_RE.test(startTime)) errors.push({ field: "startTime", reason: "invalid" });
  const location = text(errors, "location", b.location, MEETING_LOCATION_MAX);
  const url = text(errors, "url", b.url, MEETING_LOCATION_MAX);
  if (url && !/^https?:\/\/\S+$/.test(url)) errors.push({ field: "url", reason: "invalid" });
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { title, weekday, startTime, location, url } };
}

/** 定例の作成 (最初の回の番号・日付つき)。 */
export function parseCreateMeeting(body: unknown): ParseResult<CreateMeetingRequest> {
  const b = rec(body);
  const base = parseMeetingSettings(body);
  const errors: MeetingFieldError[] = base.ok ? [] : [...base.errors];
  const firstNumber = typeof b.firstNumber === "number" && Number.isInteger(b.firstNumber) && b.firstNumber >= 1 && b.firstNumber <= MEETING_NUMBER_MAX ? b.firstNumber : 0;
  if (!firstNumber) errors.push({ field: "firstNumber", reason: "invalid" });
  if (!isIsoDate(b.firstDate)) errors.push({ field: "firstDate", reason: "invalid" });
  if (!base.ok || errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { ...base.value, firstNumber, firstDate: b.firstDate as ISODate } };
}

function parseHomework(errors: MeetingFieldError[], field: string, v: unknown): Homework[] {
  return list(errors, field, v, MEETING_ITEMS_MAX).map((raw, i) => {
    const h = rec(raw);
    const f = `${field}[${i}]`;
    const due = h.due === null || h.due === undefined || h.due === "" ? null : isIsoDate(h.due) ? h.due : (errors.push({ field: `${f}.due`, reason: "invalid" }), null);
    const fromNumber = typeof h.fromNumber === "number" && Number.isInteger(h.fromNumber) && h.fromNumber >= 1 ? h.fromNumber : null;
    return {
      id: id(errors, `${f}.id`, h.id),
      text: text(errors, `${f}.text`, h.text, MEETING_TEXT_MAX),
      assignee: text(errors, `${f}.assignee`, h.assignee, MEETING_TITLE_MAX),
      due,
      done: h.done === true,
      fromNumber,
    };
  });
}

/** 回の中身を検査・正規化する (前後の空白を落とす。空の項目はそのまま残す = 書きかけを消さない)。 */
export function parseSessionContent(body: unknown, field = "content"): ParseResult<SessionContent> {
  const b = rec(body);
  const errors: MeetingFieldError[] = [];
  const sections = list(errors, `${field}.sections`, b.sections, MEETING_SECTIONS_MAX).map((raw, i) => {
    const s = rec(raw);
    const f = `${field}.sections[${i}]`;
    return {
      id: id(errors, `${f}.id`, s.id),
      title: text(errors, `${f}.title`, s.title, MEETING_TITLE_MAX),
      presenter: text(errors, `${f}.presenter`, s.presenter, MEETING_TITLE_MAX),
      keepItems: s.keepItems === true,
      items: list(errors, `${f}.items`, s.items, MEETING_ITEMS_MAX).map((rawItem, j) => {
        const it = rec(rawItem);
        return {
          id: id(errors, `${f}.items[${j}].id`, it.id),
          text: text(errors, `${f}.items[${j}].text`, it.text, MEETING_TEXT_MAX),
          note: text(errors, `${f}.items[${j}].note`, it.note, MEETING_NOTE_MAX),
        };
      }),
    };
  });
  const attendees = list(errors, `${field}.attendees`, b.attendees, MEETING_PEOPLE_MAX).map((raw, i) => {
    const a = rec(raw);
    const status = (ATTENDANCE_STATUSES as readonly unknown[]).includes(a.status) ? (a.status as AttendanceStatus) : "unknown";
    return { id: id(errors, `${field}.attendees[${i}].id`, a.id), name: text(errors, `${field}.attendees[${i}].name`, a.name, MEETING_TITLE_MAX), status };
  });
  const decisions = list(errors, `${field}.decisions`, b.decisions, MEETING_ITEMS_MAX).map((raw, i) => {
    const d = rec(raw);
    return { id: id(errors, `${field}.decisions[${i}].id`, d.id), text: text(errors, `${field}.decisions[${i}].text`, d.text, MEETING_TEXT_MAX) };
  });
  const homework = parseHomework(errors, `${field}.homework`, b.homework);
  const carriedHomework = parseHomework(errors, `${field}.carriedHomework`, b.carriedHomework);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { sections, attendees, decisions, homework, carriedHomework } };
}

/** 回の保存 (日付・中身・楽観ロック)。 */
export function parseUpdateSession(body: unknown): ParseResult<UpdateSessionRequest> {
  const b = rec(body);
  const content = parseSessionContent(b.content);
  const errors: MeetingFieldError[] = content.ok ? [] : [...content.errors];
  if (!isIsoDate(b.date)) errors.push({ field: "date", reason: "invalid" });
  const expectedVersion = typeof b.expectedVersion === "number" && Number.isInteger(b.expectedVersion) ? b.expectedVersion : -1;
  if (expectedVersion < 0) errors.push({ field: "expectedVersion", reason: "invalid" });
  if (!content.ok || errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { date: b.date as ISODate, content: content.value, expectedVersion } };
}

/** 画面で新しい項目に振る id (回の中で一意なら十分)。 */
export function newLocalId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
