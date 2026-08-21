// Inline user management for a SINGLE user, rendered in place inside the roster
// (design: "1画面で完結"). This is the whole管理surface — 表示名インライン編集 /
// 在籍に戻す・利用停止 / ロール割当 — so admins never navigate to a separate
// per-user screen. The standalone UserDetailPage (deep-link / 補助) reuses this same
// component, keeping behaviour identical.
//
// Mounted only while its row is selected, so seeding local edit state directly from
// props always starts from the freshest saved state (mirrors RolePermissionsEditor).
import { useState } from "react";
import type { identity } from "@dub/types";
import { Button, TextField, ConfirmDialog, Modal, FormField, Divider } from "@dub/ui";
import { RoleAssignmentList } from "./RoleAssignmentList";
import { RoleAssignDialog } from "./RoleAssignDialog";
import { UserPasswordSection } from "./UserPasswordSection";
import { usePatchUser, useDeleteUser } from "../hooks/useRosterApi";
import { usePermissions } from "../hooks/usePermissions";
import { useToast } from "../hooks/useToast";
import { errorMessage } from "../lib/errorDisplay";

const sectionStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 12 };
const actionsStyle: React.CSSProperties = { display: "flex", gap: 8, flexWrap: "wrap" };
const metaStyle: React.CSSProperties = { color: "var(--dub-color-fg-muted, #57606a)", fontSize: 13, margin: 0 };
const rolesHeaderStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
};
const rolesTitleStyle: React.CSSProperties = { fontWeight: 600, fontSize: 14 };
const dangerZoneStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: 12,
  borderRadius: 8,
  border: "1px solid var(--dub-color-danger-fg, #cf222e)",
};
const dangerTitleStyle: React.CSSProperties = { fontWeight: 600, fontSize: 14, color: "var(--dub-color-danger-fg, #cf222e)" };

export function UserInlineEditor({
  user,
  currentUserId,
  events = [],
}: {
  user: identity.IdentityUser;
  currentUserId: string;
  events?: { id: string; name: string }[];
}) {
  const patch = usePatchUser(user.id);
  const del = useDeleteUser();
  const { can } = usePermissions();
  const { toast } = useToast();
  const canAdmin = can("identity:admin");

  const [displayName, setDisplayName] = useState(user.displayName);
  const [githubLogin, setGithubLogin] = useState(user.githubLogin ?? "");
  const [statusConfirm, setStatusConfirm] = useState<identity.UserStatus | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState("");

  // active -> disable; anything else (disabled / invited / rejected) -> reactivate.
  const nextStatus: identity.UserStatus = user.status === "active" ? "disabled" : "active";
  // Physical delete is the SECOND stage of 論理削除→物理削除: offered only once the
  // user is already non-active (利用停止 / 招待中 / 却下), and gated by a typed-name match.
  const canHardDelete = canAdmin && user.status !== "active";
  const deleteConfirmed = deleteText.trim() === user.displayName;

  function closeDelete() {
    setDeleteOpen(false);
    setDeleteText("");
  }
  function confirmDelete() {
    if (!deleteConfirmed) return;
    del.mutate(user.id, { onSuccess: closeDelete });
  }

  function saveProfile() {
    patch.mutate(
      { displayName: displayName.trim(), githubLogin: githubLogin.trim() || null },
      { onSuccess: () => toast({ kind: "success", title: "プロフィールを更新しました" }) },
    );
  }

  function applyStatus() {
    if (!statusConfirm) return;
    const reactivating = statusConfirm === "active";
    patch.mutate(
      { status: statusConfirm },
      {
        onSuccess: () => toast({ kind: "success", title: reactivating ? "在籍に戻しました" : "利用停止にしました" }),
        onError: (err) => toast({ kind: "error", title: "変更に失敗しました", description: errorMessage(err) }),
      },
    );
    setStatusConfirm(null);
  }

  return (
    <div style={sectionStyle} data-testid={`fe7-user-inline-${user.id}`}>
      <FormField label="表示名" htmlFor={`fe7-user-displayName-${user.id}`}>
        <TextField
          id={`fe7-user-displayName-${user.id}`}
          value={displayName}
          onChange={setDisplayName}
          disabled={!canAdmin}
          testId="fe7-user-displayName"
        />
      </FormField>
      <FormField label="GitHub Login" htmlFor={`fe7-user-github-${user.id}`}>
        <TextField
          id={`fe7-user-github-${user.id}`}
          value={githubLogin}
          onChange={setGithubLogin}
          disabled={!canAdmin}
          testId="fe7-user-github"
        />
      </FormField>
      <p style={metaStyle}>メール: {user.email}</p>

      {canAdmin ? (
        <div style={actionsStyle}>
          <Button variant="primary" onClick={saveProfile} disabled={patch.isPending} testId="fe7-user-save">
            保存
          </Button>
          <Button
            variant={nextStatus === "disabled" ? "danger" : "secondary"}
            onClick={() => setStatusConfirm(nextStatus)}
            testId="fe7-user-status-toggle"
          >
            {nextStatus === "disabled" ? "利用停止" : "在籍に戻す"}
          </Button>
        </div>
      ) : null}

      <Divider />

      <div style={rolesHeaderStyle}>
        <span style={rolesTitleStyle}>ロール割当</span>
        {canAdmin ? (
          <Button variant="secondary" onClick={() => setAssignOpen(true)} testId="fe7-user-assign-open">
            ロールを付与
          </Button>
        ) : null}
      </div>
      <RoleAssignmentList userId={user.id} />

      {canAdmin ? <UserPasswordSection user={user} /> : null}

      {canHardDelete ? (
        <>
          <Divider />
          <div style={dangerZoneStyle} data-testid="fe7-user-danger-zone">
            <span style={dangerTitleStyle}>危険な操作</span>
            <p style={metaStyle}>
              このユーザーは利用停止中です。ロール割当を含めレコードを完全に削除できます（取り消し不可・監査ログには履歴が残ります）。
            </p>
            <div style={actionsStyle}>
              <Button variant="danger" onClick={() => setDeleteOpen(true)} testId="fe7-user-harddelete-open">
                物理削除（完全削除）
              </Button>
            </div>
          </div>
        </>
      ) : null}

      <RoleAssignDialog
        open={assignOpen}
        userId={user.id}
        grantedBy={currentUserId}
        events={events}
        onClose={() => setAssignOpen(false)}
      />
      <ConfirmDialog
        title="在籍状態を変更"
        message={
          statusConfirm === "disabled"
            ? "このユーザーを利用停止にします。自分自身や組織内で最後の管理者の場合はサーバ側で拒否されます。"
            : "このユーザーを在籍状態に戻します。"
        }
        open={statusConfirm !== null}
        danger={statusConfirm === "disabled"}
        confirmLabel="変更する"
        onConfirm={applyStatus}
        onCancel={() => setStatusConfirm(null)}
        testId="fe7-user-status-confirm"
      />

      <Modal
        open={deleteOpen}
        onClose={closeDelete}
        title="ユーザーを完全に削除"
        testId="fe7-user-harddelete-modal"
        footer={
          <>
            <Button variant="secondary" onClick={closeDelete} testId="fe7-user-harddelete-cancel">
              キャンセル
            </Button>
            <Button
              variant="danger"
              onClick={confirmDelete}
              disabled={!deleteConfirmed || del.isPending}
              testId="fe7-user-harddelete-confirm"
            >
              完全に削除する
            </Button>
          </>
        }
      >
        <div style={sectionStyle}>
          <p style={metaStyle}>
            この操作は取り消せません。「{user.displayName}」のレコードとロール割当を完全に削除します。監査ログには履歴が残ります。
          </p>
          <FormField
            label={`確認のため表示名「${user.displayName}」を入力してください`}
            htmlFor={`fe7-user-harddelete-input-${user.id}`}
          >
            <TextField
              id={`fe7-user-harddelete-input-${user.id}`}
              value={deleteText}
              onChange={setDeleteText}
              testId="fe7-user-harddelete-input"
            />
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
