// 運営メンバー管理 top screen. Hosts the two views (チーム別 / 組織図) behind Tabs,
// plus the toolbar (メンバー追加 / チーム追加 / 印刷) and the shared create/edit dialogs
// + destructive ConfirmDialog. Read = identity:read (route gate).
//
// WRITE = the policy layer's 編集 tier on the 運営メンバー app (app:members:edit) AND
// identity:admin — the SAME requirement member-service enforces (requireMembersEdit). When
// ロール管理 sets this app to 閲覧, every create/edit/delete affordance is disabled and a
// reason banner is shown, so a 閲覧 user never presses a button that would 403.
// NOTE: the flat 一覧 tab was removed — the per-person list (氏名/ロール/アドレス/ログイン
// 紐付け) is owned by the ユーザー名簿 side, which the members app is being merged into.
import { useMemo, useState } from "react";
import {
  PageHeader,
  Button,
  Tabs,
  ConfirmDialog,
  SkeletonLoader,
  ErrorState,
} from "@dub/ui";
import { ApiError, toDisplayableError } from "../../lib/api-client.tsx";
import { useAppCapability } from "../../auth/AuthProvider.tsx";
import { AppReadOnlyNotice } from "../../auth/AppReadOnlyNotice.tsx";
import { useMembersOverview, useDeleteMember, useDeleteTeam, useAccountLabels } from "./hooks.ts";
import { RosterExportMenu } from "./RosterExportMenu.tsx";
import { orgChartOrder } from "./orgChartOrder.ts";
import { TeamsView } from "./TeamsView.tsx";
import { OrgChartView } from "./OrgChartView.tsx";
import { MemberFormDialog } from "./MemberFormDialog.tsx";
import { TeamFormDialog } from "./TeamFormDialog.tsx";
import type { MemberTeam, OrgMember } from "./contracts.ts";
import styles from "./members.module.css";

type TabId = "teams" | "org";

export function MembersPage(): JSX.Element {
  const { canEdit } = useAppCapability("members");
  const overview = useMembersOverview();
  const deleteMember = useDeleteMember();
  const deleteTeam = useDeleteTeam();

  const [tab, setTab] = useState<TabId>("teams");
  const [memberDialog, setMemberDialog] = useState<{ open: boolean; editing: OrgMember | null }>({ open: false, editing: null });
  const [teamDialog, setTeamDialog] = useState<{ open: boolean; editing: MemberTeam | null }>({ open: false, editing: null });
  const [confirm, setConfirm] = useState<
    | { kind: "member"; target: OrgMember }
    | { kind: "team"; target: MemberTeam }
    | null
  >(null);

  const teams = overview.data?.teams ?? [];
  const members = overview.data?.members ?? [];
  // 辞退(declined)はチーム別/組織図には出さない(データは保持・辞退者は運営名簿の
  // 「辞退者」フィルタで参照)。OrgChartView も内部で declined を除外しているが、
  // チーム別ビューと母集団を揃えるためここで先に落とす。
  const rosterMembers = useMemo(() => members.filter((m) => m.status !== "declined"), [members]);

  // ダウンロード用: 運営名簿(/members/roster)と同じ列・同じ並び(組織図順)で出す。この画面には
  // 絞り込みが無いので母集団は表示中と同じ「辞退を除く全員」。
  const teamsById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const accountLabels = useAccountLabels();
  const exportMembers = useMemo(() => orgChartOrder(rosterMembers), [rosterMembers]);

  const openAddMember = () => setMemberDialog({ open: true, editing: null });
  const openEditMember = (m: OrgMember) => setMemberDialog({ open: true, editing: m });
  const openAddTeam = () => setTeamDialog({ open: true, editing: null });
  const openEditTeam = (t: MemberTeam) => setTeamDialog({ open: true, editing: t });

  const confirmDelete = () => {
    if (!confirm) return;
    if (confirm.kind === "member") deleteMember.mutate(confirm.target.id);
    else deleteTeam.mutate(confirm.target.id);
    setConfirm(null);
  };

  if (overview.isLoading) return <SkeletonLoader testId="members-loading" />;
  if (overview.isError) {
    const display = ApiError.isApiError(overview.error)
      ? toDisplayableError(overview.error)
      : { code: "UNKNOWN", message: "読み込みに失敗しました", retryable: true };
    return <ErrorState error={display} onRetry={() => void overview.refetch()} />;
  }

  return (
    <div data-testid="members-page">
      <div className={styles.noPrint}>
        <AppReadOnlyNotice appId="members" testId="members-readonly-notice" />
        <PageHeader
          title="運営メンバー"
          description="運営メンバーの招待状況と所属チームを管理します（組織図PDFの代替）"
          actions={
            <span style={{ display: "inline-flex", gap: "var(--dub-space-2)", alignItems: "center" }}>
              <RosterExportMenu
                members={exportMembers}
                teamsById={teamsById}
                accountLabels={accountLabels}
                testId="members-export"
              />
              <Button variant="secondary" iconLeft={<span aria-hidden>👥</span>} disabled={!canEdit} onClick={openAddTeam} testId="members-add-team">
                チームを追加
              </Button>
              <Button variant="primary" iconLeft={<span aria-hidden>＋</span>} disabled={!canEdit} onClick={openAddMember} testId="members-add-member">
                メンバーを追加
              </Button>
            </span>
          }
        />

        <div className={styles.toolbar}>
          <Tabs
            items={[
              { id: "teams", label: "チーム別" },
              { id: "org", label: "組織図" },
            ]}
            activeId={tab}
            onChange={(id) => setTab(id as TabId)}
            testId="members-tabs"
          />
          <div className={styles.toolbarSpacer} />
          {tab === "org" ? (
            <Button variant="secondary" onClick={() => window.print()} testId="members-print">
              印刷 / PNG
            </Button>
          ) : null}
        </div>
      </div>

      {tab === "teams" ? (
        <TeamsView
          teams={teams}
          members={rosterMembers}
          readOnly={!canEdit}
          onEditMember={openEditMember}
          onDeleteMember={(m) => setConfirm({ kind: "member", target: m })}
          onEditTeam={openEditTeam}
          onDeleteTeam={(t) => setConfirm({ kind: "team", target: t })}
        />
      ) : null}
      {tab === "org" ? <OrgChartView teams={teams} members={rosterMembers} /> : null}

      <MemberFormDialog
        open={memberDialog.open}
        onClose={() => setMemberDialog({ open: false, editing: null })}
        teams={teams}
        editing={memberDialog.editing}
        members={members}
      />
      <TeamFormDialog
        open={teamDialog.open}
        onClose={() => setTeamDialog({ open: false, editing: null })}
        editing={teamDialog.editing}
      />

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === "team" ? "チームを削除" : "メンバーを削除"}
        message={
          confirm?.kind === "team"
            ? `「${confirm.target.name}」を削除します。メンバーはこのチームから外れます（メンバー自体は残ります）。`
            : `「${confirm?.target.name ?? ""}」を削除します。よろしいですか？`
        }
        danger
        confirmLabel="削除"
        cancelLabel="キャンセル"
        onConfirm={confirmDelete}
        onCancel={() => setConfirm(null)}
        testId="members-confirm-delete"
      />
    </div>
  );
}
