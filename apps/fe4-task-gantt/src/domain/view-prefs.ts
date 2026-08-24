/// <reference lib="dom" />
// Per-user gantt view preferences (design: "view state that survives a revisit").
// The gantt toolbar owns several view knobs — timeline granularity (day/week/
// month), the status filter, the archive toggle, and the team selection. None of
// these are server state, so re-opening the workspace used to reset them to the
// defaults every time. This module persists them PER USER + PER EVENT so the same
// person returning to the same event's gantt sees exactly what they left.
//
// Storage choice: localStorage, scoped by userId+eventId in the key. There is no
// user-prefs backend service in the ecosystem yet, and FE2's storage convention
// is explicitly "UI settings only, no PII" under a `dub.*` key namespace
// (see apps/fe2-app-shell/src/store/uiStore.tsx). These knobs are pure UI view
// state (an enum, a couple of status strings, ids already visible in the URL),
// so localStorage keyed by the current user is the right, convention-aligned home
// — and it satisfies the hard requirement (same user, same revisit → restored)
// with zero backend surface. A future multi-device sync can swap `loadPrefs`/
// `savePrefs` for a user-prefs API without touching the call sites.
import type { common, gantt, task } from "@dub/types";
import { emptyFilter, type TaskFilterState } from "./task-query";

/** Bump when the persisted shape changes incompatibly (older blobs are dropped). */
export const PREFS_VERSION = 1 as const;

const KEY_PREFIX = "dub.fe4.gantt.prefs";
const DEFAULT_ZOOM: gantt.GanttZoom = "week";

const ALL_ZOOM: readonly gantt.GanttZoom[] = ["day", "week", "month"];
const ALL_STATUS: readonly task.TaskStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
];

/** The view knobs we persist. Kept intentionally small and PII-free. */
export interface GanttViewPrefs {
  /** timeline granularity chip (月/週/日). */
  zoom: gantt.GanttZoom;
  /** status filter chips (empty = show all). */
  status: task.TaskStatus[];
  /** "アーカイブ含む" toggle. */
  includeArchived: boolean;
  /** team view selection (undefined = 全体表示). */
  teamId?: common.TeamId;
  /** assignee narrowing, when set by a caller. */
  assigneeId?: common.UserId;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function local(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage disabled / SSR / privacy mode
  }
}

/** Stable per-(user,event) storage scope. Anonymous/loading users share "anon". */
export function prefsScope(userId: common.UserId | null | undefined, eventId: common.EventId): string {
  return `${userId ?? "anon"}::${eventId}`;
}

function storageKey(userId: common.UserId | null | undefined, eventId: common.EventId): string {
  return `${KEY_PREFIX}.${prefsScope(userId, eventId)}`;
}

interface StoredBlob {
  v: number;
  zoom?: unknown;
  status?: unknown;
  includeArchived?: unknown;
  teamId?: unknown;
  assigneeId?: unknown;
}

function isZoom(v: unknown): v is gantt.GanttZoom {
  return typeof v === "string" && (ALL_ZOOM as readonly string[]).includes(v);
}
function isStatus(v: unknown): v is task.TaskStatus {
  return typeof v === "string" && (ALL_STATUS as readonly string[]).includes(v);
}

/** Parse+validate a raw JSON string into prefs, or null if absent/garbage/stale. */
export function parsePrefs(raw: string | null): GanttViewPrefs | null {
  if (!raw) return null;
  let blob: StoredBlob;
  try {
    blob = JSON.parse(raw) as StoredBlob;
  } catch {
    return null;
  }
  if (!blob || typeof blob !== "object" || blob.v !== PREFS_VERSION) return null;
  const status = Array.isArray(blob.status) ? blob.status.filter(isStatus) : [];
  const prefs: GanttViewPrefs = {
    zoom: isZoom(blob.zoom) ? blob.zoom : DEFAULT_ZOOM,
    status,
    includeArchived: blob.includeArchived === true,
  };
  if (typeof blob.teamId === "string" && blob.teamId.length > 0) prefs.teamId = blob.teamId;
  if (typeof blob.assigneeId === "string" && blob.assigneeId.length > 0) prefs.assigneeId = blob.assigneeId;
  return prefs;
}

export function serializePrefs(prefs: GanttViewPrefs): string {
  const blob: StoredBlob = {
    v: PREFS_VERSION,
    zoom: prefs.zoom,
    status: prefs.status,
    includeArchived: prefs.includeArchived,
    ...(prefs.teamId !== undefined ? { teamId: prefs.teamId } : {}),
    ...(prefs.assigneeId !== undefined ? { assigneeId: prefs.assigneeId } : {}),
  };
  return JSON.stringify(blob);
}

export function loadPrefs(
  userId: common.UserId | null | undefined,
  eventId: common.EventId,
  store: StorageLike | null = local(),
): GanttViewPrefs | null {
  if (!store) return null;
  return parsePrefs(store.getItem(storageKey(userId, eventId)));
}

export function savePrefs(
  userId: common.UserId | null | undefined,
  eventId: common.EventId,
  prefs: GanttViewPrefs,
  store: StorageLike | null = local(),
): void {
  if (!store) return;
  try {
    store.setItem(storageKey(userId, eventId), serializePrefs(prefs));
  } catch {
    /* quota / disabled — non-fatal, the view just won't persist */
  }
}

/** Reset: forget this user+event's saved view (the "リセット" control). */
export function clearPrefs(
  userId: common.UserId | null | undefined,
  eventId: common.EventId,
  store: StorageLike | null = local(),
): void {
  store?.removeItem(storageKey(userId, eventId));
}

/** The default granularity when nothing is persisted. */
export function defaultZoom(): gantt.GanttZoom {
  return DEFAULT_ZOOM;
}

/** Overlay persisted knobs onto a base filter (keeps eventId + non-persisted fields). */
export function applyPrefsToFilter(
  base: TaskFilterState,
  prefs: GanttViewPrefs | null,
): TaskFilterState {
  if (!prefs) return base;
  return {
    ...base,
    status: [...prefs.status],
    includeArchived: prefs.includeArchived,
    ...(prefs.teamId !== undefined ? { teamId: prefs.teamId } : { teamId: undefined }),
    ...(prefs.assigneeId !== undefined ? { assigneeId: prefs.assigneeId } : { assigneeId: undefined }),
  };
}

/** Extract the persistable knobs from the live filter + current zoom. */
export function filterToPrefs(filter: TaskFilterState, zoom: gantt.GanttZoom): GanttViewPrefs {
  return {
    zoom,
    status: [...filter.status],
    includeArchived: filter.includeArchived,
    ...(filter.teamId !== undefined ? { teamId: filter.teamId } : {}),
    ...(filter.assigneeId !== undefined ? { assigneeId: filter.assigneeId } : {}),
  };
}

/** Convenience: the fully-default prefs for an event (used by reset paths/tests). */
export function defaultPrefs(): GanttViewPrefs {
  return { zoom: DEFAULT_ZOOM, status: [], includeArchived: false };
}

/** Convenience: default filter for an event (mirrors emptyFilter, re-exported for callers). */
export function defaultFilter(eventId: common.EventId): TaskFilterState {
  return emptyFilter(eventId);
}
