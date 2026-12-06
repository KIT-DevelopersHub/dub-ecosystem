// #880: マイタスク and ガント are ONE app 「タスク」 with two views (ガント / カンバン): one launcher
// tile, one ロール管理 row (app:tasks:*). Each view keeps its URL (/me/tasks = カンバン,
// /events/:id/tasks/gantt or /gantt = ガント); the tabs at the top move between them, and the
// app's entry (/tasks) reopens the view used last on this device (first time: カンバン).
// Pure helpers so the switch is unit-testable without a router.
import type { common, task } from "@dub/types";
import { BOARD_COLUMNS, canTransition } from "./status-transitions";

export type TaskHubView = "gantt" | "kanban";

/** The view a first-time visitor gets. */
export const DEFAULT_TASK_HUB_VIEW: TaskHubView = "kanban";

/** Where this device remembers the last view of the タスク app (shared with the shell's /gantt landing). */
export const LAST_VIEW_STORAGE_KEY = "dub:task-hub-view";

export function loadLastView(): TaskHubView {
  try {
    const raw = globalThis.localStorage?.getItem(LAST_VIEW_STORAGE_KEY);
    return raw === "gantt" || raw === "kanban" ? raw : DEFAULT_TASK_HUB_VIEW;
  } catch {
    return DEFAULT_TASK_HUB_VIEW;
  }
}

export function saveLastView(view: TaskHubView): void {
  try {
    globalThis.localStorage?.setItem(LAST_VIEW_STORAGE_KEY, view);
  } catch {
    /* storage unavailable (private mode / quota): the entry falls back to カンバン */
  }
}

/** Same key the shell's イベント switcher writes (fe2 features/gantt/selectedEventStore). */
export const SELECTED_EVENT_STORAGE_KEY = "dub:selected-event";

export function loadLastSelectedEvent(): common.EventId | null {
  try {
    const raw = globalThis.localStorage?.getItem(SELECTED_EVENT_STORAGE_KEY);
    return raw && raw.trim() ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Where a tab leads. ガント needs an event: the one on screen, else the last one the user
 * worked in, else the shell's /gantt landing (event picker).
 */
export function taskHubPath(view: TaskHubView, eventId: common.EventId | null): string {
  if (view === "kanban") return "/me/tasks";
  return eventId ? `/events/${eventId}/tasks/gantt` : "/gantt";
}

/** Where the タスク app's entry (/tasks) lands: the last view used here, for the last event. */
export function taskHubEntryPath(): string {
  return taskHubPath(loadLastView(), loadLastSelectedEvent());
}

/** Kanban columns = the existing task statuses, in board order. */
export const KANBAN_COLUMNS: readonly task.TaskStatus[] = BOARD_COLUMNS;

export function groupByStatus(tasks: readonly task.Task[]): Record<task.TaskStatus, task.Task[]> {
  const out = Object.fromEntries(KANBAN_COLUMNS.map((s) => [s, [] as task.Task[]])) as Record<
    task.TaskStatus,
    task.Task[]
  >;
  for (const t of tasks) out[t.status]?.push(t);
  return out;
}

/** Whether a card may move to `to`: editable (#881 rules), a real change, and an allowed transition. */
export function canMoveCard(t: task.Task, to: task.TaskStatus, canEdit: (id: common.TaskId) => boolean): boolean {
  return t.status !== to && canTransition(t.status, to) && canEdit(t.id);
}
