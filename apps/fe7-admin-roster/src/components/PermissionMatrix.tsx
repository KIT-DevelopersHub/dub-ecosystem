import type { identity } from "@dub/types";
import { Badge, Switch } from "@dub/ui";
import {
  buildMatrix,
  toggleMatrixKey,
  isKeyOn,
  rowCounts,
  OPERATION_COLUMNS,
  type MatrixCellKey,
  type MatrixRow,
} from "../lib/permissionMatrixModel";
import type { CatalogEntry } from "../lib/permissionMatrix";

// The role permissions render as ONE TABLE (matrix): each ROW is a launcher app
// (APP_MANIFEST-driven groups — reusing task-46's app grouping) plus a trailing
// 共通・システム連携 row; each COLUMN is an operation level (閲覧 / 編集・作成 / 管理);
// each CELL holds that app×operation's RBAC key(s) as on/off toggles. So the whole
// role is visible at a glance and any app×operation can be flipped in place. Cells with
// no matching key for that app render as a disabled 「—」 (該当なし). The RBAC keys and
// their effects are unchanged (see lib/permissionMatrixModel) — this is layout only.
//
// Sticky first column (app name) + sticky header row (操作) keep both axes readable when
// the table scrolls. @dub/tokens with literal fallbacks so it degrades gracefully.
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
  minWidth: 720,
  fontSize: 14,
};
const headThStyle: React.CSSProperties = {
  position: "sticky",
  top: 0,
  zIndex: 3,
  background: "var(--dub-color-surface-muted, #f5f7fa)",
  borderBottom: "2px solid var(--dub-color-border-default, #dde1e9)",
  padding: "10px 14px",
  textAlign: "left",
  verticalAlign: "bottom",
};
const cornerThStyle: React.CSSProperties = {
  ...headThStyle,
  left: 0,
  zIndex: 4,
  minWidth: 190,
};
const colTitleStyle: React.CSSProperties = { fontWeight: 700, fontSize: 14 };
const colHintStyle: React.CSSProperties = {
  display: "block",
  fontWeight: 400,
  fontSize: 11.5,
  color: "var(--dub-color-text-muted, #6f7a90)",
  marginTop: 3,
  maxWidth: 220,
  lineHeight: 1.4,
};
const rowHeadThStyle: React.CSSProperties = {
  position: "sticky",
  left: 0,
  zIndex: 2,
  background: "var(--dub-color-surface-base, #ffffff)",
  borderRight: "1px solid var(--dub-color-border-default, #dde1e9)",
  borderBottom: "1px solid var(--dub-color-border-subtle, #eef1f5)",
  padding: "14px 14px",
  textAlign: "left",
  verticalAlign: "top",
  minWidth: 190,
};
const rowNameStyle: React.CSSProperties = { fontWeight: 700, fontSize: 14.5 };
const rowCountStyle: React.CSSProperties = {
  display: "block",
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 12,
  marginTop: 6,
};
const cellStyle: React.CSSProperties = {
  borderBottom: "1px solid var(--dub-color-border-subtle, #eef1f5)",
  borderLeft: "1px solid var(--dub-color-border-subtle, #eef1f5)",
  padding: "10px 12px",
  verticalAlign: "top",
  minWidth: 200,
};
const naCellStyle: React.CSSProperties = {
  ...cellStyle,
  background: "var(--dub-color-surface-muted, #f7f8fa)",
  color: "var(--dub-color-text-disabled, #aab2c0)",
  textAlign: "center",
};
const toggleWrapStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 12 };
const toggleRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 8,
  padding: "6px 8px",
  borderRadius: 6,
};
const toggleOnStyle: React.CSSProperties = { background: "var(--dub-color-success-50, #ecfdf3)" };
const switchWrapStyle: React.CSSProperties = { flex: 1, minWidth: 0 };
const labelBlockStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 };
const labelLineStyle: React.CSSProperties = { display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" };
const nameStyle: React.CSSProperties = { fontWeight: 600, fontSize: 13.5 };
const dangerousNameStyle: React.CSSProperties = { ...nameStyle, color: "var(--dub-color-danger-600, #d92d20)" };
const keyHintStyle: React.CSSProperties = {
  color: "var(--dub-color-text-muted, #6f7a90)",
  fontSize: 11,
  fontFamily: "var(--dub-font-family-mono, monospace)",
};
const lockHintStyle: React.CSSProperties = { color: "var(--dub-color-text-muted, #6f7a90)", fontSize: 11, fontWeight: 600 };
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
const badgeWrapStyle: React.CSSProperties = { flex: "none", paddingTop: 1 };

export function PermissionMatrix({
  catalog,
  selected,
  disabled,
  onChange,
  idPrefix = "fe7",
  lockedKeys = [],
}: {
  catalog: readonly CatalogEntry[];
  selected: readonly identity.PermissionKey[];
  disabled?: boolean;
  onChange: (next: identity.PermissionKey[]) => void;
  // testid namespace. Default "fe7" (single matrix per screen). Inline editors on the
  // role list pass a per-role prefix so multiple matrices never collide on the page.
  idPrefix?: string;
  // Keys that stay on and cannot be toggled off even when the rest of the matrix is
  // editable — e.g. identity:admin on the admin role (self-lockout guard).
  lockedKeys?: readonly identity.PermissionKey[];
}) {
  const rows = buildMatrix(catalog);
  const locked = new Set(lockedKeys);

  const renderCell = (row: MatrixRow, colId: "view" | "edit" | "manage") => {
    const keys = row.cells[colId];
    if (keys.length === 0) {
      return (
        <td key={colId} style={naCellStyle} data-testid={`${idPrefix}-matrix-na-${row.id}-${colId}`} aria-label="該当なし">
          —
        </td>
      );
    }
    return (
      <td key={colId} style={cellStyle} data-testid={`${idPrefix}-matrix-cell-${row.id}-${colId}`}>
        <div style={toggleWrapStyle}>{keys.map((cell) => renderToggle(cell))}</div>
      </td>
    );
  };

  const renderToggle = (cell: MatrixCellKey) => {
    const on = isKeyOn(selected, cell);
    const isLocked = locked.has(cell.key);
    return (
      <div key={cell.key} style={{ ...toggleRowStyle, ...(on ? toggleOnStyle : null) }}>
        <div style={switchWrapStyle}>
          <Switch
            id={`${idPrefix}-sw-${cell.key}`}
            checked={on}
            disabled={disabled || isLocked}
            onChange={() => onChange(toggleMatrixKey(selected, cell))}
            testId={`${idPrefix}-matrix-key-${cell.key}`}
            label={
              <span style={labelBlockStyle}>
                <span style={labelLineStyle}>
                  <span style={cell.dangerous ? dangerousNameStyle : nameStyle}>
                    {cell.label}
                    {cell.dangerous ? " ⚠" : ""}
                  </span>
                  <span style={keyHintStyle}>{cell.key}</span>
                  {isLocked ? <span style={lockHintStyle}>🔒 固定</span> : null}
                </span>
                <span style={srOnlyStyle} data-testid={`${idPrefix}-matrix-desc-${cell.key}`}>
                  {cell.description}
                  {isLocked ? "（締め出し防止のため外せません）" : ""}
                  {cell.openToAll ? "（ログイン中の全員に公開）" : ""}
                </span>
              </span>
            }
          />
        </div>
        <span style={badgeWrapStyle}>
          <Badge tone={on ? "success" : "neutral"} testId={`${idPrefix}-matrix-state-${cell.key}`}>
            {on ? "オン" : "オフ"}
          </Badge>
        </span>
      </div>
    );
  };

  return (
    <div style={scrollWrapStyle} data-testid={`${idPrefix}-permission-matrix`}>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th scope="col" style={cornerThStyle}>
              アプリ / 権限
            </th>
            {OPERATION_COLUMNS.map((col) => (
              <th key={col.id} scope="col" style={headThStyle} data-testid={`${idPrefix}-matrix-col-${col.id}`}>
                <span style={colTitleStyle}>{col.label}</span>
                <span style={colHintStyle}>{col.hint}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const { on, total } = rowCounts(row, selected);
            return (
              <tr key={row.id} data-testid={`${idPrefix}-matrix-row-${row.id}`}>
                <th scope="row" style={rowHeadThStyle}>
                  <span style={rowNameStyle}>{row.label}</span>
                  <span style={rowCountStyle} data-testid={`${idPrefix}-matrix-count-${row.id}`}>
                    {on} / {total} 有効
                  </span>
                </th>
                {OPERATION_COLUMNS.map((col) => renderCell(row, col.id))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
