import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { gantt, common } from "@dub/types";
import { useApiClient } from "./client-context";
import { getGantt, getGanttFresh } from "./endpoints";

/** queryKey rooted at the FeatureModule id ("tasks") per FE2 rule. */
export function ganttQueryKey(eventId: common.EventId) {
  return ["tasks", "gantt", eventId] as const;
}

export function useGanttData(eventId: common.EventId) {
  const client = useApiClient();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ganttQueryKey(eventId),
    queryFn: (): Promise<gantt.GanttChartDTO> => getGantt(client, eventId),
  });
  /** Read the LIVE cached rows at call time (not a render-snapshot). Deferred
   *  commands (undo/redo run long after they were pushed) must compute against
   *  the current bar positions, else a relative shift is applied to a stale base
   *  and overshoots — see the parent drag-shift undo bug. */
  const currentRows = (): gantt.GanttChartDTO["rows"] =>
    qc.getQueryData<gantt.GanttChartDTO>(ganttQueryKey(eventId))?.rows ?? [];
  /** after an edit, refetch with Cache-Control: no-cache (design test 6). */
  const refetchFresh = async () => {
    const fresh = await getGanttFresh(client, eventId);
    qc.setQueryData(ganttQueryKey(eventId), fresh);
    return fresh;
  };
  /** Optimistically move/resize a bar in the cache so the timeline updates the
   *  same tick as the drag drop (before the persist round-trip resolves). */
  const setRowScheduleOptimistic = (
    taskId: common.TaskId,
    startsAt: common.ISODateTime | null,
    endsAt: common.ISODateTime | null,
  ) => {
    qc.setQueryData<gantt.GanttChartDTO>(ganttQueryKey(eventId), (old) =>
      old
        ? { ...old, rows: old.rows.map((r) => (r.taskId === taskId ? { ...r, startsAt, endsAt } : r)) }
        : old,
    );
  };
  /** Optimistically add a freshly-created row (+ its dependency lines) so the new
   *  bar appears the same tick 作成 is pressed — before the create/refetch round
   *  trips resolve. The authoritative refetch later replaces the whole DTO, so this
   *  provisional row is naturally superseded (no manual swap needed). */
  const addRowOptimistic = (row: gantt.GanttRow, deps: gantt.GanttDependencyLine[] = []) => {
    qc.setQueryData<gantt.GanttChartDTO>(ganttQueryKey(eventId), (old) =>
      old
        ? {
            ...old,
            rows: [...old.rows.filter((r) => r.taskId !== row.taskId), row],
            dependencies: [...old.dependencies.filter((d) => !deps.some((n) => n.id === d.id)), ...deps],
          }
        : old,
    );
  };
  /** Roll back a provisional row + any lines touching it (create failed). */
  const removeRowOptimistic = (taskId: common.TaskId) => {
    qc.setQueryData<gantt.GanttChartDTO>(ganttQueryKey(eventId), (old) =>
      old
        ? {
            ...old,
            rows: old.rows.filter((r) => r.taskId !== taskId),
            dependencies: old.dependencies.filter((d) => d.fromTaskId !== taskId && d.toTaskId !== taskId),
          }
        : old,
    );
  };
  return { ...query, currentRows, refetchFresh, setRowScheduleOptimistic, addRowOptimistic, removeRowOptimistic };
}
