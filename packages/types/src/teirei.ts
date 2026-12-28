// 定例 Meeting アプリ (drive-share-service /meetings/teirei)。カレンダー > ミーティング で作った「繰り返しの定例」を
// 一覧にし、その回 (日付) ごとに Google Drive 上の「議事録」(Google ドキュメント) と「資料」(Google スライド) を
// 紐付ける。ファイルの中身は Drive にだけあり、Dub は回 × 種類 → ファイル ID の対応だけを持って埋め込み表示する。
// パス・URL の読み取り・埋め込み URL・ファイル名の作り方はここが SoT (サーバ・画面・demo が同じ関数を使う)。
import type { ISODate, ISODateTime, UserId } from "./common";
import type { MeetingRecurrence } from "./meeting";

export type DocKind = "minutes" | "slides";
export const DOC_KINDS: readonly DocKind[] = ["minutes", "slides"];
export const DOC_KIND_LABELS: Readonly<Record<DocKind, string>> = { minutes: "議事録", slides: "資料" };

/** Google のファイルの種類 (議事録 = ドキュメント・資料 = スライド)。 */
export const DOC_MIME: Readonly<Record<DocKind, string>> = {
  minutes: "application/vnd.google-apps.document",
  slides: "application/vnd.google-apps.presentation",
};
export const FOLDER_MIME = "application/vnd.google-apps.folder";

/** 作り方: 前の回のファイルをコピー / テンプレートをコピー / 空のファイル。 */
export type DocSource = "previous" | "template" | "blank";
export const DOC_SOURCES: readonly DocSource[] = ["previous", "template", "blank"];
/** 紐付けた経緯 (linked = 既にある Drive のファイルの URL を貼った)。 */
export type DocOrigin = DocSource | "linked";

const BASE = "/meetings/teirei";

/** api-gateway の /api/v1 を除いたパス。サーバのルートと画面が同じ関数を使う。 */
export function teireiPath(): string {
  return BASE;
}
export function settingsPath(meetingId: string): string {
  return `${BASE}/${encodeURIComponent(meetingId)}/settings`;
}
export function docPath(meetingId: string, date: ISODate, kind: DocKind): string {
  return `${BASE}/${encodeURIComponent(meetingId)}/docs/${encodeURIComponent(date)}/${kind}`;
}

/** 回 × 種類に紐付いた Drive のファイル。 */
export interface MeetingDoc {
  meetingId: string;
  date: ISODate;
  kind: DocKind;
  fileId: string;
  /** 紐付けた時点の Drive のファイル名。 */
  name: string;
  origin: DocOrigin;
  createdBy: UserId;
  createdAt: ISODateTime;
}

/** 定例ごとの作り方の設定。どれも Drive のファイル ID (無ければ null)。 */
export interface TeireiSettings {
  /** 議事録のテンプレート (Google ドキュメント)。 */
  minutesTemplateId: string | null;
  /** 資料のテンプレート (Google スライド)。 */
  slidesTemplateId: string | null;
  /** 作ったファイルを置くフォルダ。共有はこのフォルダに従う (Drive共有でロールに共有しておく)。 */
  folderId: string | null;
}

export const EMPTY_SETTINGS: TeireiSettings = { minutesTemplateId: null, slidesTemplateId: null, folderId: null };

export interface TeireiOccurrence {
  date: ISODate;
  startsAt: ISODateTime;
  minutes: MeetingDoc | null;
  slides: MeetingDoc | null;
}

/** 一覧の 1 件 = カレンダーの繰り返しミーティング 1 つ (単発は出さない)。 */
export interface TeireiMeeting {
  id: string;
  title: string;
  recurrence: Exclude<MeetingRecurrence, "none">;
  startsAt: ISODateTime;
  durationMinutes: number;
  until: ISODate | null;
  /** 招待しているロール・人の名前 (「、」区切り)。 */
  targetName: string;
  meetUrl: string | null;
  /** Google カレンダーの予定。 */
  htmlLink: string | null;
  settings: TeireiSettings;
  /** 新しい回が先。過去 OCCURRENCE_PAST_DAYS 日〜先 OCCURRENCE_FUTURE_DAYS 日と、ファイルが紐付いた回。 */
  occurrences: TeireiOccurrence[];
}

export const OCCURRENCE_PAST_DAYS = 120;
export const OCCURRENCE_FUTURE_DAYS = 35;

/** GET /meetings/teirei。account.email = Drive共有 で繋いだ Google アカウント (null = 未接続)。 */
export interface ListTeireiResponse {
  items: TeireiMeeting[];
  account: { email: string | null };
}

/** POST /meetings/teirei/:meetingId/docs/:date/:kind = Drive にファイルを作って紐付ける。 */
export interface CreateDocRequest {
  from: DocSource;
}

/** 作成の結果。sharedRoles = 定例の対象のうち、編集者として共有したロールの名前 (フォルダの共有は別に受け継ぐ)。 */
export interface CreateDocResponse {
  doc: MeetingDoc;
  sharedRoles: string[];
}

/** PUT /meetings/teirei/:meetingId/docs/:date/:kind = 既にある Drive のファイルを紐付ける。 */
export interface LinkDocRequest {
  url: string;
}

/** PUT /meetings/teirei/:meetingId/settings。値は Drive の URL か ID (空 = 外す)。 */
export interface UpdateSettingsRequest {
  minutesTemplate: string;
  slidesTemplate: string;
  folder: string;
}

// ---- 議題欄 (回ごとの議題リスト。T-1232 ②) ----

export type AgendaStatus = "todo" | "doing" | "done";
export const AGENDA_STATUSES: readonly AgendaStatus[] = ["todo", "doing", "done"];
export const isAgendaStatus = (v: unknown): v is AgendaStatus => (AGENDA_STATUSES as readonly unknown[]).includes(v);
export const AGENDA_MAX_ITEMS = 50;
export const AGENDA_TITLE_MAX = 200;

export function agendaPath(meetingId: string, date: ISODate): string {
  return `${BASE}/${encodeURIComponent(meetingId)}/agenda/${encodeURIComponent(date)}`;
}

export interface AgendaItem {
  id: string;
  title: string;
  /** 目安の時間 (分)。無ければ null。 */
  minutes: number | null;
  /** 資料 (スライド) のページ ID。進行中にこのページを出す。無ければ null。 */
  slidePageId: string | null;
  status: AgendaStatus;
}

/** GET /meetings/teirei/:meetingId/agenda/:date。並びは進行の順。 */
export interface AgendaResponse {
  meetingId: string;
  date: ISODate;
  items: AgendaItem[];
}

/** PUT /meetings/teirei/:meetingId/agenda/:date = その回の議題を丸ごと置き換える (id があれば引き継ぐ。status の既定は todo)。 */
export interface UpdateAgendaRequest {
  items: Array<{ id?: string; title: string; minutes?: number | null; slidePageId?: string | null; status?: AgendaStatus }>;
}

// ---- Drive の URL ----

const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/** Drive / Docs / Slides の URL (または ID そのもの) からファイル ID を取り出す。読めなければ null。 */
export function parseDriveFileId(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (ID_RE.test(s)) return s;
  // URL は使わない (@dub/types は DOM / Node の型に依らない)。
  const m = s.match(/^https?:\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/);
  if (!m || !/(^|\.)google\.com$/.test(m[1]!.toLowerCase())) return null;
  const path = m[2]!.match(/\/(?:d|folders)\/([A-Za-z0-9_-]{10,200})/);
  if (path) return path[1]!;
  const q = (m[3] ?? "").match(/[?&]id=([A-Za-z0-9_-]{10,200})(?:&|$)/);
  return q ? q[1]! : null;
}

/** 画面に埋め込む URL (閲覧用。編集は openUrl で Google を開く)。 */
export function embedUrl(kind: DocKind, fileId: string, pageId?: string | null): string {
  const id = encodeURIComponent(fileId);
  if (kind === "minutes") return `https://docs.google.com/document/d/${id}/preview`;
  // pageId = スライドの 1 ページを開いた状態で埋め込む (議題の進行用)。
  return `https://docs.google.com/presentation/d/${id}/embed?start=false&loop=false${pageId ? `#slide=id.${encodeURIComponent(pageId)}` : ""}`;
}

/** 「Google で開く」(編集)。 */
export function openUrl(kind: DocKind, fileId: string): string {
  const id = encodeURIComponent(fileId);
  return kind === "minutes" ? `https://docs.google.com/document/d/${id}/edit` : `https://docs.google.com/presentation/d/${id}/edit`;
}

export function folderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
}

/** 作るファイルの名前: 「全体定例 議事録 2026-12-07」。 */
export function docName(meetingTitle: string, date: ISODate, kind: DocKind): string {
  return `${meetingTitle} ${DOC_KIND_LABELS[kind]} ${date}`;
}

/** 前の回 (date より前で、その種類のファイルがある一番新しい回)。 */
export function previousDoc(occurrences: readonly TeireiOccurrence[], date: ISODate, kind: DocKind): MeetingDoc | null {
  let best: MeetingDoc | null = null;
  for (const o of occurrences) {
    const d = o[kind];
    if (d && o.date < date && (!best || o.date > best.date)) best = d;
  }
  return best;
}

export function isIsoDate(v: unknown): v is ISODate {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const isDocKind = (v: unknown): v is DocKind => (DOC_KINDS as readonly unknown[]).includes(v);
export const isDocSource = (v: unknown): v is DocSource => (DOC_SOURCES as readonly unknown[]).includes(v);

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

/** 「2026/12/07 (月)」。 */
export function formatDate(date: ISODate): string {
  const [y, m, d] = date.split("-");
  return `${y}/${m}/${d} (${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]})`;
}

/** 「毎週 月曜 20:05」など (時刻は JST)。 */
export function scheduleLabel(m: Pick<TeireiMeeting, "recurrence" | "startsAt">): string {
  const jst = new Date(Date.parse(m.startsAt) + 9 * 3_600_000);
  const wd = WEEKDAYS[jst.getUTCDay()];
  const time = `${String(jst.getUTCHours()).padStart(2, "0")}:${String(jst.getUTCMinutes()).padStart(2, "0")}`;
  const n = Math.ceil(jst.getUTCDate() / 7);
  const head = m.recurrence === "weekly" ? `毎週 ${wd}曜` : m.recurrence === "biweekly" ? `隔週 ${wd}曜` : `毎月 第${n} ${wd}曜`;
  return `${head} ${time}`;
}
