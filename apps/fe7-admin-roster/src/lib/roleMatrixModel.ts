// Pure model for the ROLE × PERMISSION matrix (the classic RBAC grid): COLUMNS = roles
// (admin / organizer / member + every custom role), ROWS = permission items grouped by
// launcher app (reusing task-46/60's app grouping — an app heading followed by that app's
// operation permissions as nested rows), each CELL = whether that role holds that
// permission (an on/off toggle). One screen shows every role's permission holdings at a
// glance.
//
// This is a DISPLAY re-layout only. It reuses buildMatrix (app grouping + operation
// classification) and flattens each app group's operation cells into a linear list of leaf
// permission rows, keeping the app heading as a section row. The RBAC catalog
// (@dub/types PERMISSION_CATALOG) stays a frozen wire contract: no key, effect, `domain`
// or `dangerous` flag changes here. No React → exhaustively unit-testable.
import type { CatalogEntry } from "./permissionMatrix";
import {
  buildMatrix,
  OPERATION_COLUMNS,
  type MatrixCellKey,
  type OperationColumn,
} from "./permissionMatrixModel";

/** A launcher-app (or 共通・システム連携) section heading row. */
export interface RoleMatrixGroupRow {
  kind: "group";
  /** Group id = backing catalog domain (or COMMON_GROUP_ID). */
  id: string;
  /** Japanese heading (launcher app label / combined / 共通・システム連携). */
  label: string;
  /** True for the trailing cross-cutting/system group. */
  isCommon: boolean;
}

/** One leaf permission row (an app×operation key), rendered under its group heading. */
export interface RoleMatrixPermRow {
  kind: "perm";
  /** Unique row id (`<groupId>::<key>`), so duplicate keys never collide across groups. */
  id: string;
  /** Owning group id. */
  groupId: string;
  /** Operation tier of this permission (閲覧 / 編集・作成 / 管理) for a small row badge. */
  operation: OperationColumn;
  /** The toggleable key + its label/description/flags (shared with the single-role matrix). */
  cell: MatrixCellKey;
}

export type RoleMatrixRow = RoleMatrixGroupRow | RoleMatrixPermRow;

/** Human label for an operation tier (for the per-row badge). */
export function operationLabel(op: OperationColumn): string {
  return OPERATION_COLUMNS.find((c) => c.id === op)?.label ?? op;
}

/**
 * Flatten the app-grouped matrix into an ordered list of rows for the role×permission grid:
 * for each app group emit a `group` heading row, then its permission leaves in operation
 * order (閲覧 → 編集・作成 → 管理). Pure + total: every catalog key becomes exactly one perm row.
 */
export function buildRoleMatrixRows(catalog: readonly CatalogEntry[]): RoleMatrixRow[] {
  const groups = buildMatrix(catalog);
  const rows: RoleMatrixRow[] = [];
  for (const g of groups) {
    rows.push({ kind: "group", id: g.id, label: g.label, isCommon: g.isCommon });
    for (const col of OPERATION_COLUMNS) {
      for (const cell of g.cells[col.id]) {
        rows.push({ kind: "perm", id: `${g.id}::${cell.key}`, groupId: g.id, operation: col.id, cell });
      }
    }
  }
  return rows;
}

/** Just the leaf permission rows (no group headings) — handy for tests/counts. */
export function permRows(catalog: readonly CatalogEntry[]): RoleMatrixPermRow[] {
  return buildRoleMatrixRows(catalog).filter((r): r is RoleMatrixPermRow => r.kind === "perm");
}
