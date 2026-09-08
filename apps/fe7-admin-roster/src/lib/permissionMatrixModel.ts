// Pure model for the ROLE PERMISSION MATRIX (table form): rows = launcher apps
// (APP_MANIFEST-driven groups, reusing task-46's groupByApp), columns = operation
// levels (閲覧 / 編集・作成 / 管理), each intersecting CELL = the RBAC key(s) of that
// app that fall in that operation level, rendered as on/off toggles.
//
// This is a DISPLAY re-layout only. The RBAC catalog (@dub/types PERMISSION_CATALOG)
// stays a frozen wire contract: no key, effect, `domain` or `dangerous` flag changes
// here. Every non-"app" capability key AND every per-app access key (app:*:view /
// app:*:edit) is placed into exactly one (row, column) cell (MECE), so the whole role
// is visible and editable in one table. No React → exhaustively unit-testable.
import type { identity } from "@dub/types";
import { groupByApp, type AppGroup } from "./appGroups";
import { appAccessLevel, setAppAccessLevel, type AppAccessRow } from "./appAccessMatrix";
import { togglePermission, type CatalogEntry } from "./permissionMatrix";
import { permissionLabel, permissionDescription } from "./permissionLabels";

export type OperationColumn = "view" | "edit" | "manage";

/** The matrix columns, in display order (横軸 = 操作レベル). */
export const OPERATION_COLUMNS: { id: OperationColumn; label: string; hint: string }[] = [
  { id: "view", label: "閲覧", hint: "見るだけ（読み取り）" },
  { id: "edit", label: "編集・作成", hint: "作成・編集・送信など（実行）" },
  { id: "manage", label: "管理", hint: "管理・モデレート・削除など（強い権限）" },
];

// Which operation column a permission key belongs to, keyed by the ACTION segment
// (everything after the domain prefix). Per-app keys (domain "app") are handled
// separately (view/edit tier is explicit in the key). The classification is by
// semantics of the verb, NOT by the `dangerous` flag, so it is stable if a flag flips.
const MANAGE_ACTIONS = new Set(["admin", "moderate", "delete", "read_all", "deploy", "dns"]);
const EDIT_ACTIONS = new Set(["write", "create", "send", "sync", "broadcast_publish"]);
const VIEW_ACTIONS = new Set(["read", "view", "inbox:self", "prefs:self"]);

/**
 * Classify a capability key into an operation column. Total: any future/unknown action
 * falls back to 編集・作成 (a visible, non-privileged middle) so a new catalog key is
 * always representable in the table rather than vanishing.
 */
export function classifyKey(key: string): OperationColumn {
  if (key.startsWith("app:")) return key.endsWith(":edit") ? "edit" : "view";
  const action = key.slice(key.indexOf(":") + 1);
  if (MANAGE_ACTIONS.has(action)) return "manage";
  if (VIEW_ACTIONS.has(action)) return "view";
  if (EDIT_ACTIONS.has(action)) return "edit";
  return "edit";
}

/** One toggleable permission inside a matrix cell. */
export interface MatrixCellKey {
  key: identity.PermissionKey;
  /** Short Japanese label for the toggle (the column already conveys view/edit/manage). */
  label: string;
  /** One-line plain-Japanese outcome description (tooltip + a11y). */
  description: string;
  dangerous: boolean;
  /** True for per-app access keys (app:*:view / app:*:edit) — edit co-carries view. */
  isAppAccess: boolean;
  /** The owning app-access row (only for isAppAccess keys) — drives the edit⇒view rule. */
  appRow?: AppAccessRow;
  /** Whether this key's launcher tile is open to any authenticated user (hint). */
  openToAll?: boolean;
}

export interface MatrixRow {
  /** Row id = the backing catalog domain (or COMMON_GROUP_ID). */
  id: string;
  /** Japanese row heading (launcher app label / combined / 共通・システム連携). */
  label: string;
  /** True for the trailing cross-cutting/system row. */
  isCommon: boolean;
  /** Keys per operation column. An empty list renders as a disabled N/A cell. */
  cells: Record<OperationColumn, MatrixCellKey[]>;
}

function appViewLabel(row: AppAccessRow, multiApp: boolean): string {
  return multiApp ? row.label : "アプリを開く";
}
function appEditLabel(row: AppAccessRow, multiApp: boolean): string {
  return multiApp ? row.label : "作成・編集";
}

/**
 * Build the full matrix: one row per app-group (launcher order) + a trailing 共通 row,
 * each with its keys bucketed into the 閲覧 / 編集・作成 / 管理 columns. Pure + total.
 */
export function buildMatrix(catalog: readonly CatalogEntry[]): MatrixRow[] {
  const groups = groupByApp(catalog);
  return groups.map((g: AppGroup) => {
    const cells: Record<OperationColumn, MatrixCellKey[]> = { view: [], edit: [], manage: [] };
    const multiApp = g.apps.length > 1;

    // Per-app access tier: view key → 閲覧 cell, edit key → 編集 cell.
    for (const row of g.apps) {
      cells.view.push({
        key: row.view,
        label: appViewLabel(row, multiApp),
        description: permissionDescription(row.view, `${row.label} アプリを開いて閲覧できます。`),
        dangerous: false,
        isAppAccess: true,
        appRow: row,
        openToAll: row.openToAll,
      });
      cells.edit.push({
        key: row.edit,
        label: appEditLabel(row, multiApp),
        description: permissionDescription(row.edit, `${row.label} アプリ内での作成・編集ができます（閲覧を含む）。`),
        dangerous: false,
        isAppAccess: true,
        appRow: row,
      });
    }

    // Fine-grained capabilities: classify each into its operation column.
    for (const e of g.entries) {
      const col = classifyKey(e.key);
      cells[col].push({
        key: e.key as identity.PermissionKey,
        label: permissionLabel(e.key, e.name),
        description: permissionDescription(e.key, e.description),
        dangerous: e.dangerous,
        isAppAccess: false,
      });
    }

    return { id: g.id, label: g.label, isCommon: g.isCommon, cells };
  });
}

/**
 * Toggle one matrix cell key, returning a NEW sorted key set. Per-app access keys keep
 * the edit⇒view invariant (turning 編集 on co-adds 閲覧; turning 閲覧 off clears 編集) so
 * the resolved permission set is identical to the old AppAccessRow control. Capability
 * keys toggle independently (unchanged effect).
 */
export function toggleMatrixKey(
  selected: readonly identity.PermissionKey[],
  cell: MatrixCellKey,
): identity.PermissionKey[] {
  if (!cell.isAppAccess || !cell.appRow) return togglePermission(selected, cell.key);
  const row = cell.appRow;
  const level = appAccessLevel(selected, row);
  const isViewKey = cell.key === row.view;
  if (isViewKey) {
    // 閲覧 toggle: on↔off flips the whole app (off clears both keys).
    return setAppAccessLevel(selected, row, level === "off" ? "view" : "off");
  }
  // 編集 toggle: on adds edit (+view); off drops to 閲覧まで (keeps view).
  return setAppAccessLevel(selected, row, level === "edit" ? "view" : "edit");
}

/** Whether a cell key is currently granted (edit implies its own presence; view is literal). */
export function isKeyOn(selected: readonly identity.PermissionKey[], cell: MatrixCellKey): boolean {
  if (cell.isAppAccess && cell.appRow) {
    const level = appAccessLevel(selected, cell.appRow);
    return cell.key === cell.appRow.view ? level !== "off" : level === "edit";
  }
  return selected.includes(cell.key);
}

/** on / total grantable keys in a row (all cells), for the row summary badge. */
export function rowCounts(
  row: MatrixRow,
  selected: readonly identity.PermissionKey[],
): { on: number; total: number } {
  let on = 0;
  let total = 0;
  for (const col of OPERATION_COLUMNS) {
    for (const cell of row.cells[col.id]) {
      total++;
      if (isKeyOn(selected, cell)) on++;
    }
  }
  return { on, total };
}
