import { useState } from "react";
import type { identity } from "@dub/types";
import { PageHeader, Button, ConfirmDialog, EmptyState, ErrorState, SkeletonList } from "@dub/ui";
import { useRoles, useDeleteRole, usePermissionCatalog, useSetRolePermissions } from "../hooks/useRosterApi";
import { usePermissions } from "../hooks/usePermissions";
import { useToast } from "../hooks/useToast";
import { RolePermissionMatrix } from "./RolePermissionMatrix";
import { ChatDeletionPolicySection } from "./ChatDeletionPolicySection";
import { toggleMatrixKey, type MatrixCellKey } from "../lib/permissionMatrixModel";
import { lockedKeysForRole } from "../lib/permissionMatrix";
import { errorMessage, displayError } from "../lib/errorDisplay";

// Single-screen role management as ONE role×permission MATRIX: COLUMNS = every role
// (admin / organizer / member + all custom roles), ROWS = permission items grouped by
// launcher app, each CELL = whether that role holds that permission (an on/off toggle).
// The whole org's permission model is visible at a glance and any role×permission is
// flipped in place — no per-role tab switching, no navigation to a second screen.
//
// Toggling is OPTIMISTIC ([[optimistic-ui-principle]]): the cached roles list updates
// instantly and rolls back on error. System-fixed grants (admin's identity:admin +
// app:admin:*) render as 🔒 locked toggles; the server also enforces the self-lockout guard.
const skeletonStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 8 };
const hintStyle: React.CSSProperties = { color: "var(--dub-color-text-muted, #57606a)", fontSize: 13, marginBottom: 12 };

export function RoleListPage({ onNew }: { onNew?: () => void }) {
  const roles = useRoles();
  const catalog = usePermissionCatalog();
  const del = useDeleteRole();
  const setPerms = useSetRolePermissions();
  const { can } = usePermissions();
  const { toast } = useToast();
  const [pendingDelete, setPendingDelete] = useState<identity.Role | null>(null);
  const canAdmin = can("identity:admin");

  function confirmDelete() {
    if (!pendingDelete) return;
    del.mutate(pendingDelete.id, {
      onSuccess: () => { toast({ kind: "success", title: "ロールを削除しました" }); setPendingDelete(null); },
      onError: (err) => { toast({ kind: "error", title: "削除に失敗しました", description: errorMessage(err) }); setPendingDelete(null); },
    });
  }

  // Flip one role×permission cell. Locked keys never reach here (their toggle is disabled),
  // but we defend anyway so a role can never lose a self-lockout key from the grid.
  function handleToggle(role: identity.Role, cell: MatrixCellKey) {
    const next = toggleMatrixKey(role.permissions, cell);
    const locked = lockedKeysForRole(role);
    if (locked.some((k) => !next.includes(k))) {
      toast({ kind: "error", title: "この権限は外せません", description: "admin ロールのシステム固定権限は削除できません。" });
      return;
    }
    setPerms.mutate({ roleId: role.id, permissions: next });
  }

  const items = roles.data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="ロール管理"
        description="各ロール（列）に対して権限（行）のオン/オフを切り替えます。1画面で全ロールの権限を俯瞰できます。"
        testId="fe7-roles-header"
        actions={canAdmin ? <Button variant="primary" onClick={onNew} testId="fe7-roles-new">ロールを作成</Button> : null}
      />
      {roles.isLoading || catalog.isLoading ? (
        // Loading MUST show a skeleton, not fall through to EmptyState, so the user can
        // tell "loading" from "no roles" (FRONTEND_GUIDE §5).
        <div style={skeletonStyle} data-testid="fe7-roles-skeleton">
          <SkeletonList rows={6} />
        </div>
      ) : roles.isError ? (
        <ErrorState error={displayError(roles.error)} onRetry={() => roles.refetch()} testId="fe7-roles-error" />
      ) : items.length === 0 ? (
        <EmptyState title="ロールがありません" testId="fe7-roles-empty" />
      ) : catalog.data ? (
        <>
          <p style={hintStyle} data-testid="fe7-roles-matrix-hint">
            列 = ロール、行 = 権限。マスをオンにするとそのロールにその権限が付与されます（⚠ は強い権限、🔒 は外せないシステム固定）。
          </p>
          <RolePermissionMatrix
            roles={items}
            catalog={catalog.data}
            canEdit={canAdmin}
            onToggle={handleToggle}
            onDeleteRole={canAdmin ? (role) => setPendingDelete(role) : undefined}
          />
        </>
      ) : (
        <p>権限カタログを読み込み中…</p>
      )}

      {/* Workspace-wide chat setting — not per-role, so it lives below the role matrix.
          Today all tiers default to 完全に消す(hard); this is the 器 for a future split. */}
      <div style={{ marginTop: 24 }}>
        <ChatDeletionPolicySection />
      </div>

      <ConfirmDialog
        title="ロールを削除"
        message={`「${pendingDelete?.name}」を削除します。よろしいですか？`}
        open={pendingDelete !== null}
        danger
        confirmLabel="削除する"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
        testId="fe7-roles-delete-confirm"
      />
    </div>
  );
}
