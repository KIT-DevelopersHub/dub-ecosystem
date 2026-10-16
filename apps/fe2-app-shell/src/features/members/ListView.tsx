// 一覧ビュー: every member in one DataTable, with status badge + team chips + linked
// account + row actions. Search filters by name / role.
//
// 列が多い名簿なので、各列に minWidth + noWrap を与えてセルを 1 行に保つ。テーブルの
// 自然幅がコンテナを超えたら DataTable の overflow-x:auto で横スクロールになり（ページ本体は
// スクロールしない）、氏名やアカウント状態が 2〜3 行に折り返す崩れを防ぐ。長い値
// （メール・連絡先・氏名）は <Truncate> で省略（…）＋ title ツールチップにして幅を暴走させない。
//
// さらに横スクロールを抑えるため DataTable の「表示列」ピッカー(columnHiding)を有効化する。
// 既定 on = 主要列(氏名/担当・役割/ステータス/所属チーム/連絡先) と 操作列(hideable:false・常時表示)。
// 情報過多で幅の広い列(ローマ字/学科/学年/学校メール/Gmail)は defaultHidden で初期 off にし、
// 初期表示の横スクロールを最小化する。developershub.jpメール(紐付いたアカウント)は既定表示 ON。
// 選択は localStorage にユーザー単位で保存され、全部 on にすれば従来どおり全列表示。
//
// 列見出しの文字列は rosterColumns.ts(ROSTER_COLUMN_HEADER)が単一の真実で、この表と
// ダウンロード(CSV / Excel)の両方が同じ定義を読む。氏名ローマ字 / フリガナ / 所属チーム名の
// 組み立ても同じモジュールを共有し、画面と配布物で値がズレないようにする。
import { DataTable, Tag, Button, IconButton, EmptyState } from "@dub/ui";
import type { ColumnDef } from "@dub/ui";
import type { MemberTeam, OrgMember } from "./contracts.ts";
import { MemberStatusBadge } from "./MemberStatusBadge.tsx";
import { hasStatusBadge } from "./memberStatus.ts";
import { ROSTER_COLUMN_HEADER, kanaName, romajiName } from "./rosterColumns.ts";

/** 未入力セルの表示。表では空白だと「列ズレ」に見えるので "—" を置く(配布物では空文字)。 */
const DASH = "—";
function orDash(value: string | null | undefined): string {
  return value && value.trim().length > 0 ? value : DASH;
}

/** 1 行に収めつつ長い値は省略（…）+ ホバーで全文（title）。max はセルの上限幅. */
function Truncate({ text, max = "16rem" }: { text: string; max?: string }): JSX.Element {
  const has = text.trim().length > 0 && text !== "—";
  return (
    <span
      title={has ? text : undefined}
      style={{
        display: "inline-block",
        maxWidth: max,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        verticalAlign: "middle",
      }}
    >
      {text}
    </span>
  );
}

export function ListView({
  members,
  teamsById,
  accountLabels,
  leaderNames,
  onEdit,
  onDelete,
  onLink,
  onUnlink,
}: {
  members: OrgMember[];
  teamsById: Map<string, MemberTeam>;
  /** identity userId -> display label (email/name) for the linked-account column. */
  accountLabels: Map<string, string>;
  /** member id -> 氏名: リーダー列で leaderId を氏名表示する。省略時は列を出さない。 */
  leaderNames?: Map<string, string>;
  onEdit: (m: OrgMember) => void;
  onDelete: (m: OrgMember) => void;
  onLink: (m: OrgMember) => void;
  onUnlink: (m: OrgMember) => void;
}): JSX.Element {
  const columns: ColumnDef<OrgMember>[] = [
    { key: "name", header: ROSTER_COLUMN_HEADER.name, minWidth: "9rem", noWrap: true, cell: (m) => <Truncate text={m.name} max="12rem" /> },
    { key: "nameKana", header: ROSTER_COLUMN_HEADER.nameKana, minWidth: "9rem", noWrap: true, cell: (m) => <Truncate text={orDash(kanaName(m))} max="12rem" /> },
    { key: "nameRomaji", header: ROSTER_COLUMN_HEADER.nameRomaji, minWidth: "11rem", noWrap: true, defaultHidden: true, cell: (m) => <Truncate text={orDash(romajiName(m))} max="14rem" /> },
    { key: "department", header: ROSTER_COLUMN_HEADER.department, minWidth: "7rem", noWrap: true, defaultHidden: true, cell: (m) => m.department ?? DASH },
    { key: "grade", header: ROSTER_COLUMN_HEADER.grade, minWidth: "5rem", noWrap: true, defaultHidden: true, cell: (m) => m.grade ?? DASH },
    { key: "role", header: ROSTER_COLUMN_HEADER.role, minWidth: "9rem", noWrap: true, cell: (m) => <Truncate text={m.roleTitle ?? DASH} max="12rem" /> },
    ...(leaderNames
      ? [
          {
            key: "leader",
            header: ROSTER_COLUMN_HEADER.leader,
            minWidth: "8rem",
            noWrap: true,
            cell: (m: OrgMember) => (
              <Truncate text={m.leaderId ? leaderNames.get(m.leaderId) ?? DASH : DASH} max="10rem" />
            ),
          } as ColumnDef<OrgMember>,
        ]
      : []),
    { key: "status", header: ROSTER_COLUMN_HEADER.status, minWidth: "7rem", noWrap: true, cell: (m) => (hasStatusBadge(m.status) ? <MemberStatusBadge status={m.status} testId={`members-status-${m.id}`} /> : <span data-testid={`members-status-${m.id}`}>{DASH}</span>) },
    {
      key: "account",
      header: ROSTER_COLUMN_HEADER.account,
      minWidth: "13rem",
      noWrap: true,
      cell: (m) =>
        m.identityUserId ? (
          <span style={{ display: "inline-flex", gap: "var(--dub-space-1)", alignItems: "center", maxWidth: "13rem" }} data-testid={`members-account-${m.id}`}>
            <Tag tone="success">
              <Truncate text={accountLabels.get(m.identityUserId) ?? m.identityUserId} max="9rem" />
            </Tag>
            <IconButton name="x" aria-label={`${m.name} のアカウント紐付けを解除`} onClick={() => onUnlink(m)} testId={`members-unlink-${m.id}`} />
          </span>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => onLink(m)} testId={`members-link-${m.id}`}>
            未設定・紐付け
          </Button>
        ),
    },
    {
      key: "teams",
      header: ROSTER_COLUMN_HEADER.teams,
      minWidth: "10rem",
      cell: (m) =>
        m.teamIds.length === 0 ? (
          DASH
        ) : (
          <span style={{ display: "inline-flex", gap: "var(--dub-space-1)", flexWrap: "wrap" }}>
            {m.teamIds.map((id) => (
              <Tag key={id} tone="brand">
                {teamsById.get(id)?.name ?? "?"}
              </Tag>
            ))}
          </span>
        ),
    },
    { key: "contact", header: ROSTER_COLUMN_HEADER.contact, minWidth: "9rem", noWrap: true, cell: (m) => <Truncate text={m.contact ?? DASH} max="12rem" /> },
    { key: "schoolEmail", header: ROSTER_COLUMN_HEADER.schoolEmail, minWidth: "13rem", noWrap: true, defaultHidden: true, cell: (m) => <Truncate text={m.schoolEmail ?? DASH} max="16rem" /> },
    { key: "gmail", header: ROSTER_COLUMN_HEADER.gmail, minWidth: "13rem", noWrap: true, defaultHidden: true, cell: (m) => <Truncate text={m.gmail ?? DASH} max="16rem" /> },
    {
      key: "actions",
      header: ROSTER_COLUMN_HEADER.actions,
      align: "right",
      minWidth: "6rem",
      noWrap: true,
      hideable: false,
      cell: (m) => (
        <span style={{ display: "inline-flex", gap: "var(--dub-space-1)", justifyContent: "flex-end" }}>
          <IconButton name="edit" aria-label={`${m.name} を編集`} onClick={() => onEdit(m)} testId={`members-edit-${m.id}`} />
          <IconButton
            name="trash"
            aria-label={`${m.name} を削除`}
            variant="danger"
            onClick={() => onDelete(m)}
            testId={`members-delete-${m.id}`}
          />
        </span>
      ),
    },
  ];

  return (
    <DataTable<OrgMember>
      columns={columns}
      rows={members}
      rowKey={(m) => m.id}
      testId="members-table"
      columnHiding={{ storageKey: "dub.members.roster.columns.v1" }}
      emptyState={<EmptyState title="メンバーがいません" description="「メンバーを追加」から登録してください" icon="users" />}
    />
  );
}
