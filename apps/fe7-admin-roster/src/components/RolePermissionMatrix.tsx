import type { identity } from "@dub/types";
import { Badge, Button, Switch } from "@dub/ui";
import {
  buildRoleMatrixRows,
  operationLabel,
  type RoleMatrixPermRow,
} from "../lib/roleMatrixModel";
import { isKeyOn } from "../lib/permissionMatrixModel";
import { lockedKeysForRole } from "../lib/permissionMatrix";
import type { CatalogEntry } from "../lib/permissionMatrix";

// The role management screen renders as ONE MATRIX (the classic RBAC grid):
//   - COLUMNS = each role (admin / organizer / member + every custom role),
//   - ROWS = permission items grouped by launcher app (task-46/60's app grouping reused:
//     an app heading row followed by that app's operation permissions as nested rows),
//   - each CELL = whether that role holds that permission, as an on/off toggle.
// So the whole org's role permissions are visible at a glance and any role×permission can
// be flipped in place. System-fixed grants (e.g. admin's identity:admin, app:admin:*) show
// as a 🔒 locked toggle that cannot be turned off (self-lockout guard); dangerous keys carry
// a ⚠. The RBAC keys and their effects are unchanged — this is layout + toggling only.
//
// The role count grows the columns, so the first column (permission) is sticky-left and the
// header row (role names) is sticky-top; the table scrolls horizontally inside its wrapper.
const scrollWrapStyle: React.CSSProperties = {
  overflowX: "auto",
  border: "1px solid var(--dub-color-border-default, #dde1e9)",
  borderRadius: 8,
  background: "var(--dub-color-surface-base, #ffffff)",
};
const tableStyle: React.CSSProperties = {
  borderCollapse: "separate",
  borderSpacing: 0,
  width: "100%",
  fontSize: 14,
};
const headThStyle: React.CSSProperties = {
  position: "sticky",
  top: 0,
  zIndex: 3,
  background: "var(--dub-color-surface-muted, #f5f7fa)",
  borderBottom: "2px solid var(--dub-color-border-default, #dde1e9)",
  borderLeft: "1px solid var(--dub-color-border-subtle, #eef1f5)",
  padding: "10px 14px",
  textAlign: "center",
  verticalAlign: "bottom",
  minWidth: 140,
  whiteSpace: "nowrap",
};
const cornerThStyle: React.CSSProperties = {
  ...headThStyle,
  left: 0,
  zIndex: 4,
  textAlign: "left",
  minWidth: 260,
};
const roleNameStyle: React.CSSProperties = { fontWeight: 700, fontSize: 14 };
const roleMetaStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 4,
};
const roleCountStyle: React.CSSProperties = {
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 11.5,
  fontWeight: 400,
};
const groupRowThStyle: React.CSSProperties = {
  position: "sticky",
  left: 0,
  zIndex: 2,
  background: "var(--dub-color-surface-muted, #eef1f5)",
  borderTop: "1px solid var(--dub-color-border-default, #dde1e9)",
  borderBottom: "1px solid var(--dub-color-border-default, #dde1e9)",
  padding: "10px 14px",
  textAlign: "left",
  fontWeight: 700,
  fontSize: 13.5,
};
const groupFillStyle: React.CSSProperties = {
  background: "var(--dub-color-surface-muted, #eef1f5)",
  borderTop: "1px solid var(--dub-color-border-default, #dde1e9)",
  borderBottom: "1px solid var(--dub-color-border-default, #dde1e9)",
};
const rowHeadThStyle: React.CSSProperties = {
  position: "sticky",
  left: 0,
  zIndex: 1,
  background: "var(--dub-color-surface-base, #ffffff)",
  borderRight: "1px solid var(--dub-color-border-default, #dde1e9)",
  borderBottom: "1px solid var(--dub-color-border-subtle, #eef1f5)",
  padding: "12px 14px",
  textAlign: "left",
  verticalAlign: "top",
  minWidth: 260,
};
const permLabelLineStyle: React.CSSProperties = { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" };
const permNameStyle: React.CSSProperties = { fontWeight: 600, fontSize: 13.5 };
const dangerNameStyle: React.CSSProperties = { ...permNameStyle, color: "var(--dub-color-danger-600, #d92d20)" };
const opBadgeWrapStyle: React.CSSProperties = { flex: "none" };
const keyHintStyle: React.CSSProperties = {
  display: "block",
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 11,
  fontFamily: "var(--dub-font-family-mono, monospace)",
  marginTop: 3,
};
const descStyle: React.CSSProperties = {
  display: "block",
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 11.5,
  marginTop: 3,
  lineHeight: 1.4,
  maxWidth: 320,
};
const cellStyle: React.CSSProperties = {
  borderBottom: "1px solid var(--dub-color-border-subtle, #eef1f5)",
  borderLeft: "1px solid var(--dub-color-border-subtle, #eef1f5)",
  padding: "10px 8px",
  textAlign: "center",
  verticalAlign: "middle",
};
const cellOnStyle: React.CSSProperties = { background: "var(--dub-color-success-50, #ecfdf3)" };
const lockHintStyle: React.CSSProperties = {
  display: "block",
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 10.5,
  fontWeight: 600,
  marginTop: 2,
};
const switchCenterStyle: React.CSSProperties = { display: "inline-flex", justifyContent: "center" };
const srOnlyStyle: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0,0,0,0)",
  whiteSpace: "nowrap",
  border: 0,
};

export function RolePermissionMatrix({
  roles,
  catalog,
  canEdit,
  onToggle,
  onDeleteRole,
  idPrefix = "fe7",
}: {
  roles: readonly identity.Role[];
  catalog: readonly CatalogEntry[];
  /** When false the whole grid is read-only (viewer lacks identity:admin). */
  canEdit: boolean;
  /** Flip one role×permission cell. Called with the role and the toggled cell key. */
  onToggle: (role: identity.Role, cell: RoleMatrixPermRow["cell"]) => void;
  /** Delete a custom role (shown in its column header). Omit to hide delete. */
  onDeleteRole?: (role: identity.Role) => void;
  idPrefix?: string;
}) {
  const rows = buildRoleMatrixRows(catalog);
  // Precompute each role's locked keys (admin keeps identity:admin + app:admin:* on).
  const lockedByRole = new Map(roles.map((r) => [r.id, new Set(lockedKeysForRole(r))]));
  const colCount = roles.length + 1;

  const renderPermRow = (row: RoleMatrixPermRow) => {
    const { cell } = row;
    return (
      <tr key={row.id} data-testid={`${idPrefix}-role-matrix-permrow-${cell.key}`}>
        <th scope="row" style={rowHeadThStyle}>
          <span style={permLabelLineStyle}>
            <span style={cell.dangerous ? dangerNameStyle : permNameStyle}>
              {cell.label}
              {cell.dangerous ? " ⚠" : ""}
            </span>
            <span style={opBadgeWrapStyle}>
              <Badge tone="neutral">{operationLabel(row.operation)}</Badge>
            </span>
          </span>
          <span style={keyHintStyle}>{cell.key}</span>
          <span style={descStyle} data-testid={`${idPrefix}-role-matrix-desc-${cell.key}`}>
            {cell.description}
            {cell.openToAll ? "（ログイン中の全員に公開）" : ""}
          </span>
        </th>
        {roles.map((role) => {
          const on = isKeyOn(role.permissions, cell);
          const isLocked = lockedByRole.get(role.id)?.has(cell.key) ?? false;
          return (
            <td
              key={role.id}
              style={{ ...cellStyle, ...(on ? cellOnStyle : null) }}
              data-testid={`${idPrefix}-role-matrix-cell-${role.id}-${cell.key}`}
            >
              <span style={switchCenterStyle}>
                <Switch
                  id={`${idPrefix}-sw-${role.id}-${cell.key}`}
                  checked={on}
                  disabled={!canEdit || isLocked}
                  onChange={() => onToggle(role, cell)}
                  testId={`${idPrefix}-role-matrix-toggle-${role.id}-${cell.key}`}
                  label={
                    <span style={srOnlyStyle}>
                      {role.name}：{cell.label}
                      {isLocked ? "（システム固定・外せません）" : ""}
                    </span>
                  }
                />
              </span>
              {isLocked ? (
                <span style={lockHintStyle} data-testid={`${idPrefix}-role-matrix-lock-${role.id}-${cell.key}`}>
                  🔒 固定
                </span>
              ) : null}
            </td>
          );
        })}
      </tr>
    );
  };

  return (
    <div style={scrollWrapStyle} data-testid={`${idPrefix}-role-matrix`}>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th scope="col" style={cornerThStyle}>
              権限 \ ロール
            </th>
            {roles.map((role) => (
              <th key={role.id} scope="col" style={headThStyle} data-testid={`${idPrefix}-role-matrix-col-${role.id}`}>
                <span style={roleMetaStyle}>
                  <span style={roleNameStyle}>{role.name}</span>
                  {role.isSystem ? (
                    <Badge tone="neutral" testId={`${idPrefix}-role-matrix-system-${role.id}`}>システム</Badge>
                  ) : (
                    <Badge tone="success" testId={`${idPrefix}-role-matrix-custom-${role.id}`}>カスタム</Badge>
                  )}
                  <span style={roleCountStyle}>{role.permissions.length} 権限</span>
                  {onDeleteRole && !role.isSystem ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onDeleteRole(role)}
                      testId={`${idPrefix}-role-matrix-delete-${role.id}`}
                    >
                      削除
                    </Button>
                  ) : null}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) =>
            row.kind === "group" ? (
              <tr key={`g-${row.id}`} data-testid={`${idPrefix}-role-matrix-group-${row.id}`}>
                <th scope="colgroup" style={groupRowThStyle}>
                  {row.label}
                </th>
                {/* Filler cells so the heading band spans the full width; the heading
                    text itself stays visible because the first cell is sticky-left. */}
                {Array.from({ length: colCount - 1 }).map((_, i) => (
                  <td key={i} style={groupFillStyle} aria-hidden="true" />
                ))}
              </tr>
            ) : (
              renderPermRow(row)
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
