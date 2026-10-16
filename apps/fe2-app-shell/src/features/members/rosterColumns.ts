// 運営名簿の「列」の単一の真実 (SoT)。
//
// 画面の表(ListView の DataTable)と ダウンロード(CSV / Excel)の双方がここを参照する。
// 列見出しの文字列を二重管理しないため、ヘッダは ROSTER_COLUMN_HEADER だけが出所。
// ステータスの日本語ラベルは memberStatus.ts(MEMBER_STATUS_LABEL)に委譲する。
//
// 画面とエクスポートで意図的に違う点が 2 つある:
//   1. 画面は列の表示/非表示をユーザーが選べる(localStorage)。エクスポートは常に
//      ROSTER_EXPORT_COLUMNS の全列を出す(表示設定に左右されない=受け取る側が困らない)。
//   2. 画面は未入力セルを "—" で埋めるが、エクスポートは空文字。表計算で "—" は
//      並べ替え/絞り込み/集計のノイズになり、「値がある」と誤読されるため。
//
// 列を増やす時はここに 1 行足すだけで画面とエクスポートの両方に反映される。PDF 出力を
// 後から足す場合も RosterExportColumn(key/header/value) をそのまま使えば列が揃う。
import type { MemberTeam, OrgMember } from "./contracts.ts";
import { statusTextLabel } from "./memberStatus.ts";

/** 名簿の列キー。"actions" は画面専用(操作ボタン列)でエクスポートには出ない。 */
export type RosterColumnKey =
  | "name"
  | "nameKana"
  | "nameRomaji"
  | "department"
  | "grade"
  | "role"
  | "leader"
  | "status"
  | "account"
  | "teams"
  | "contact"
  | "schoolEmail"
  | "gmail"
  | "actions";

/** 列見出しの単一の真実。画面の表ヘッダもエクスポートのヘッダ行もここを読む。 */
export const ROSTER_COLUMN_HEADER: Record<RosterColumnKey, string> = {
  name: "氏名",
  nameKana: "フリガナ",
  nameRomaji: "氏名（ローマ字）",
  department: "学科",
  grade: "学年",
  role: "担当・役割",
  leader: "リーダー",
  status: "ステータス",
  account: "developershub.jpメール",
  teams: "所属チーム",
  contact: "連絡先",
  schoolEmail: "学校メール",
  gmail: "Gmail",
  actions: "操作",
};

/** 1 セルに複数チームを収めるときの区切り。CSV のクォート規則を壊さない文字を使う。 */
export const TEAM_SEPARATOR = " / ";

/** エクスポート 1 セルを組み立てるのに必要な参照データ(画面と同じ Map をそのまま渡す)。 */
export interface RosterExportContext {
  /** team id -> チーム(名前の解決用)。 */
  teamsById: Map<string, MemberTeam>;
  /** identity userId -> 表示ラベル(developershub.jp メール)。 */
  accountLabels: Map<string, string>;
}

export interface RosterExportColumn {
  key: RosterColumnKey;
  header: string;
  /** 常に文字列を返す(未入力は空文字)。CSV / Excel / 将来の PDF が同じ値を使う。 */
  value: (m: OrgMember, ctx: RosterExportContext) => string;
}

/** 空白のみ・null を空文字へ畳む(セル値の正規化)。 */
function text(v: string | null | undefined): string {
  return v && v.trim().length > 0 ? v : "";
}

/** 氏名ローマ字を "Last First" で合成。未入力なら空文字。 */
export function romajiName(m: OrgMember): string {
  return [text(m.lastNameRomaji), text(m.firstNameRomaji)].filter((x) => x.length > 0).join(" ");
}

/** フリガナ(読み仮名)を "せい めい" で合成。未入力なら空文字。 */
export function kanaName(m: OrgMember): string {
  return [text(m.lastNameKana), text(m.firstNameKana)].filter((x) => x.length > 0).join(" ");
}

/** 所属チーム名を 1 セルに連結(未所属なら空文字)。未知の team id は落とさず "?" で残す。 */
export function teamNames(m: OrgMember, teamsById: Map<string, MemberTeam>): string {
  return m.teamIds.map((id) => teamsById.get(id)?.name ?? "?").join(TEAM_SEPARATOR);
}

/**
 * ダウンロードに出す列(全 11 列・固定順)。画面の列表示 ON/OFF 設定には左右されない。
 * 画面にしかない列("操作")と、組織図の親子関係用の "リーダー" は出さない
 * (リーダーは member id ベースの内部構造で、名簿の配布物としては氏名列と重複する)。
 */
export const ROSTER_EXPORT_COLUMNS: RosterExportColumn[] = [
  { key: "name", header: ROSTER_COLUMN_HEADER.name, value: (m) => text(m.name) },
  { key: "nameRomaji", header: ROSTER_COLUMN_HEADER.nameRomaji, value: (m) => romajiName(m) },
  { key: "department", header: ROSTER_COLUMN_HEADER.department, value: (m) => text(m.department) },
  { key: "grade", header: ROSTER_COLUMN_HEADER.grade, value: (m) => text(m.grade) },
  { key: "role", header: ROSTER_COLUMN_HEADER.role, value: (m) => text(m.roleTitle) },
  { key: "status", header: ROSTER_COLUMN_HEADER.status, value: (m) => statusTextLabel(m.status) },
  {
    key: "account",
    header: ROSTER_COLUMN_HEADER.account,
    value: (m, ctx) => (m.identityUserId ? ctx.accountLabels.get(m.identityUserId) ?? m.identityUserId : ""),
  },
  { key: "teams", header: ROSTER_COLUMN_HEADER.teams, value: (m, ctx) => teamNames(m, ctx.teamsById) },
  { key: "contact", header: ROSTER_COLUMN_HEADER.contact, value: (m) => text(m.contact) },
  { key: "schoolEmail", header: ROSTER_COLUMN_HEADER.schoolEmail, value: (m) => text(m.schoolEmail) },
  { key: "gmail", header: ROSTER_COLUMN_HEADER.gmail, value: (m) => text(m.gmail) },
];

/** エクスポートのヘッダ行。 */
export function rosterExportHeaders(): string[] {
  return ROSTER_EXPORT_COLUMNS.map((c) => c.header);
}

/** エクスポートの本文行(渡した順=画面に見えている順をそのまま保つ)。 */
export function rosterExportRows(members: OrgMember[], ctx: RosterExportContext): string[][] {
  return members.map((m) => ROSTER_EXPORT_COLUMNS.map((c) => c.value(m, ctx)));
}
