// Provisional (optimistic) task + gantt row builders. Task creation used to block
// the modal on a POST + a full task-list refetch + an uncached full-gantt recompute
// (3–5 serial round-trips) before anything appeared. Instead we synthesize the row
// the same way gantt-service would and paint it the same tick the user hits 作成,
// then reconcile with the server in the background. These helpers are pure so the
// bar geometry stays identical to the server read model (dto.ts) — no drift.
import type { task, gantt, common } from "@dub/types";
import type { TaskDraft } from "../components/TaskCreateModal";

const MS_PER_DAY = 86_400_000;

/** Nominal working length per priority (days). MUST mirror gantt-service dto.ts
 *  (durationDaysOf) so the provisional bar is the same width the server returns. */
const DURATION_BY_PRIORITY: Record<task.TaskPriority, number> = {
  urgent: 1,
  high: 2,
  medium: 3,
  low: 5,
};

/** done=100, else 0 — matches gantt-service progressOf (P0: no partial progress). */
function progressOf(status: task.TaskStatus): number {
  return status === "done" ? 100 : 0;
}

/** A collision-proof temporary id for the provisional task. Swapped for the real
 *  server id once the create round-trip resolves (the final refetch replaces it). */
export function provisionalTaskId(): common.TaskId {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `temp_${rand}` as common.TaskId;
}

/** True for ids minted by {@link provisionalTaskId} (still awaiting the server). */
export function isProvisionalId(id: common.TaskId): boolean {
  return typeof id === "string" && id.startsWith("temp_");
}

/** Build a full task.Task from a draft so the store shows it immediately. */
export function buildProvisionalTask(
  id: common.TaskId,
  eventId: common.EventId,
  draft: TaskDraft,
): task.Task {
  const now = new Date().toISOString() as common.ISODateTime;
  return {
    id,
    eventId,
    title: draft.title,
    description: null,
    status: draft.status,
    priority: draft.priority,
    assigneeId: draft.assigneeId,
    teamId: draft.teamId,
    dueAt: draft.dueAt,
    origin: "internal",
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };
}

/** Derive the gantt bar window exactly like gantt-service (dto.ts toRow): a task
 *  with a dueAt gets `bar = [dueAt - durationByPriority, dueAt]`; without a dueAt
 *  the bar is CPM-derived server-side, so we leave it null (row still lists). */
export function buildProvisionalRow(t: task.Task, parentTaskId: common.TaskId | null): gantt.GanttRow {
  let startsAt: common.ISODateTime | null = null;
  let endsAt: common.ISODateTime | null = null;
  if (t.dueAt) {
    const end = Date.parse(t.dueAt);
    endsAt = t.dueAt;
    startsAt = new Date(end - DURATION_BY_PRIORITY[t.priority] * MS_PER_DAY).toISOString() as common.ISODateTime;
  }
  return {
    taskId: t.id,
    title: t.title,
    startsAt,
    endsAt,
    progressPercent: progressOf(t.status),
    assigneeId: t.assigneeId,
    teamId: t.teamId ?? null,
    parentTaskId: parentTaskId ?? null,
  };
}

/** Provisional dependency lines so connectors draw the same tick. `predecessorFor`
 *  is the "＋先行タスクを作成" target: the new task becomes ITS predecessor. */
export function buildProvisionalDeps(
  newTaskId: common.TaskId,
  dependsOnIds: readonly common.TaskId[],
  predecessorFor: common.TaskId | null,
): gantt.GanttDependencyLine[] {
  const line = (from: common.TaskId, to: common.TaskId): gantt.GanttDependencyLine => ({
    id: `${from}->${to}`,
    fromTaskId: from,
    toTaskId: to,
    type: "FS",
    lagDays: 0,
  });
  const deps = dependsOnIds.map((from) => line(from, newTaskId));
  if (predecessorFor) deps.push(line(newTaskId, predecessorFor));
  return deps;
}
