import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { common, identity, task, team } from "@dub/types";
import { Button, useToast } from "@dub/ui";
import { useApiClient } from "../api/client-context";
import { listTasks, createTask, updateTask, replaceDependencies, resolveUsers, listMyTeamIds } from "../api/endpoints";
import { defaultAssignee, isAssignedToMe } from "../domain/assignee";
import type { ScopeTask } from "../domain/task-hierarchy";
import { createUserCache, ensureUsers, type UserCache } from "../domain/user-cache";
import {
  type MyTasksFilter,
  type MyTasksLens,
  emptyMyTasksFilter,
  lensQueries,
  mergeTasks,
  applyMyTasksFilter,
  sortMyTasks,
  requesterOf,
} from "../domain/my-tasks";
import { MyTasksFilterBar } from "./MyTasksFilterBar";
import { MyTaskKanban } from "./MyTaskKanban";
import { makeCanEditTask } from "../domain/permissions";
import { canMoveCard } from "../domain/task-hub-view";
import { MyTaskCreateModal, type MyTaskDraft } from "./MyTaskCreateModal";
import { TaskDetailDialog } from "./TaskDetailDialog";
import styles from "../styles/app.module.css";

const LENS_TABS: { key: MyTasksLens; label: string; hint: string }[] = [
  { key: "assigned", label: "担当", hint: "自分に割り当てられたタスク" },
  { key: "requested", label: "依頼", hint: "自分が発行したタスク" },
  { key: "all", label: "すべて", hint: "自分に関わる全タスク" },
];

export interface MyTasksPageProps {
  currentUserId: common.UserId;
  /** roster for the filter selects + create modal 依頼先. */
  people: readonly identity.UserSummary[];
  teams: readonly team.Team[];
  /** effectivePermissions (#881 edit rights on the kanban). Omitted ⇒ every card is movable
   *  (standalone hosts); the server still enforces per task. */
  permissions?: readonly identity.PermissionKey[] | null;
}

/**
 * マイタスク hub — a clear, filterable list of the tasks a person is involved in,
 * built for 300 people. Two lenses (担当 assigned-to-me / 依頼 issued-by-me) plus
 * 「すべて」, unified into one list that shows 依頼→担当 (from→to). Create is
 * optimistic (the new task appears instantly, rolls back on error).
 */
export function MyTasksPage({ currentUserId, people, teams, permissions }: MyTasksPageProps) {
  const client = useApiClient();
  const toast = useToast();

  const [lens, setLens] = useState<MyTasksLens>("assigned");
  const [filter, setFilter] = useState<MyTasksFilter>(() => emptyMyTasksFilter());
  const [tasks, setTasks] = useState<task.Task[]>([]);
  const [users, setUsers] = useState<UserCache>(() => createUserCache(people));
  const [loading, setLoading] = useState(true);
  // A failed load is an error state + 再試行, never "タスクがありません" (#855).
  const [loadError, setLoadError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<task.Task | null>(null);
  const reqSeq = useRef(0);
  // Teams I belong to (#882): the 担当 lens also lists tasks handed to one of them.
  // null = still loading (the first load waits so the list does not flash then grow).
  const [myTeamIds, setMyTeamIds] = useState<common.TeamId[] | null>(null);
  useEffect(() => {
    let alive = true;
    listMyTeamIds(client)
      .then((ids) => alive && setMyTeamIds(ids))
      .catch(() => alive && setMyTeamIds([])); // best-effort: fall back to person-only
    return () => {
      alive = false;
    };
  }, [client]);

  const teamNames = useMemo(() => new Map(teams.map((t) => [t.id, t.name] as const)), [teams]);

  // Fallback so the hub works in the shell too, where the caller may not have a roster
  // to hand: people fall back to whoever appears in the tasks.
  const effectivePeople = useMemo<readonly identity.UserSummary[]>(
    () => (people.length > 0 ? people : [...users.values()]),
    [people, users],
  );

  const currentUserName = useMemo(
    () => users.get(currentUserId)?.displayName ?? people.find((p) => p.id === currentUserId)?.displayName ?? "自分",
    [users, people, currentUserId],
  );
  // 担当は必須: 発行フォームの担当候補には必ず本人を入れる (タスクがまだ無くても本人を既定にできる)。
  const createPeople = useMemo<readonly identity.UserSummary[]>(
    () =>
      effectivePeople.some((p) => p.id === currentUserId)
        ? effectivePeople
        : [{ id: currentUserId, displayName: currentUserName, avatarUrl: null }, ...effectivePeople],
    [effectivePeople, currentUserId, currentUserName],
  );
  const createDefaultAssignee = useMemo(() => defaultAssignee(currentUserId, createPeople), [currentUserId, createPeople]);

  // 親タスク / 先行タスク pickers draw from the tasks currently loaded in the hub
  // (real ids only — never the optimistic temp rows). Predecessors are team-scoped
  // (ADR-0007) so scopeTasks carries each task's teamId; the server also enforces the
  // same-team + parent rules (二重の担保).
  const realTasks = useMemo(() => tasks.filter((t) => !t.id.startsWith("task_temp_")), [tasks]);
  const parentOptions = useMemo(
    () => realTasks.map((t) => ({ id: t.id, title: t.title })),
    [realTasks],
  );
  const scopeTasks = useMemo<readonly ScopeTask[]>(
    () => realTasks.map((t) => ({ id: t.id, title: t.title, parentTaskId: t.parentTaskId ?? null, teamId: t.teamId ?? null })),
    [realTasks],
  );

  // fetch the lens' task set (one or two self-scoped queries, merged + deduped).
  const load = useCallback(async () => {
    if (myTeamIds === null) return; // keep the skeleton until my teams are known
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const queries = lensQueries(currentUserId, lens, myTeamIds);
      const pages = await Promise.all(queries.map((q) => listTasks(client, q)));
      if (seq !== reqSeq.current) return; // a newer load superseded this one
      const merged = mergeTasks(...pages.map((p) => p.items));
      setTasks(merged);
      setLoadError(null);
    } catch (e) {
      if (seq === reqSeq.current) setLoadError(e);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [client, currentUserId, lens, myTeamIds]);

  useEffect(() => {
    void load();
  }, [load]);

  // resolve requester + assignee display names (batched, cache-backed).
  useEffect(() => {
    const ids = tasks.flatMap((t) => [requesterOf(t), t.assigneeId]);
    void ensureUsers(users, ids, (batch) => resolveUsers(client, batch)).then((c) => setUsers(new Map(c)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks]);

  const visible = useMemo(() => {
    const filtered = applyMyTasksFilter(tasks, filter);
    return sortMyTasks(filtered, filter.sort);
  }, [tasks, filter]);

  // Explicit escape hatch from the detail dialog to the full ガント workspace —
  // the row click itself now opens the dialog (feedback #2), so this no longer
  // fires on every click and the two behaviors don't conflict.
  const openWorkspace = (t: task.Task) => {
    // The ガント workspace is event-scoped (FE3 owns /events/:eventId). An unlinked
    // task (判断44) has no event workspace, so this escape hatch only applies when the
    // task is linked; the detail dialog already shows everything for unlinked tasks.
    if (t.eventId && typeof window !== "undefined") {
      window.location.assign(`/events/${t.eventId}/tasks/${t.id}`);
    }
  };

  // #881 edit rights, same rule as the gantt. Optimistic rows (temp id) are not movable
  // until the server has them.
  const canEdit = useMemo(() => {
    if (permissions === undefined) return (id: common.TaskId) => !id.startsWith("task_temp_");
    const check = makeCanEditTask(tasks, currentUserId, permissions, myTeamIds ?? []);
    return (id: common.TaskId) => !id.startsWith("task_temp_") && check(id);
  }, [tasks, currentUserId, permissions, myTeamIds]);

  // #880 kanban status change (drag or 「移動」). Optimistic: the card jumps column at once,
  // reconciles with the server row, and rolls back with a toast on failure.
  const onMove = async (t: task.Task, to: task.TaskStatus) => {
    if (!canMoveCard(t, to, canEdit)) return;
    const prevTasks = tasks;
    setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, status: to } : x)));
    try {
      const updated = await updateTask(client, t.id, { version: t.version, status: to });
      setTasks((prev) => prev.map((x) => (x.id === t.id ? updated : x)));
    } catch {
      setTasks(prevTasks);
      toast.show({ kind: "error", title: "状態を変更できませんでした", description: "もう一度お試しください。" });
    }
  };

  const onCreate = async (draft: MyTaskDraft) => {
    // optimistic: show the new task immediately with a temporary id.
    const tempId = `task_temp_${Date.now()}` as common.TaskId;
    const now = new Date().toISOString();
    const optimistic: task.Task = {
      id: tempId,
      eventId: draft.eventId,
      title: draft.title,
      description: draft.description,
      status: draft.status,
      priority: draft.priority,
      assigneeId: draft.assigneeId,
      assigneeTeamId: draft.assigneeTeamId ?? null,
      teamId: draft.teamId,
      parentTaskId: draft.parentTaskId,
      createdBy: currentUserId,
      requesterId: draft.requesterId,
      startAt: draft.startAt,
      dueAt: draft.dueAt,
      origin: "internal",
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    // only surface it in the current lens if it belongs there.
    const belongs = lens === "all" || lens === "requested" || (lens === "assigned" && isAssignedToMe({ assigneeId: draft.assigneeId, assigneeTeamId: draft.assigneeTeamId ?? null }, currentUserId, myTeamIds ?? []));
    if (belongs) setTasks((prev) => [optimistic, ...prev]);
    try {
      const created = await createTask(client, {
        ...(draft.eventId ? { eventId: draft.eventId } : {}),
        title: draft.title,
        ...(draft.description !== null ? { description: draft.description } : {}),
        priority: draft.priority,
        ...(draft.assigneeId ? { assigneeId: draft.assigneeId } : {}),
        ...(draft.assigneeTeamId ? { assigneeTeamId: draft.assigneeTeamId } : {}),
        requesterId: draft.requesterId,
        ...(draft.teamId ? { teamId: draft.teamId } : {}),
        ...(draft.startAt ? { startAt: draft.startAt } : {}),
        ...(draft.dueAt ? { dueAt: draft.dueAt } : {}),
        ...(draft.parentTaskId ? { parentTaskId: draft.parentTaskId } : {}),
      });
      // Status is not part of CreateTaskRequest (a task starts "todo") — apply a
      // non-todo choice with a follow-up patch, mirroring the gantt create form.
      let created2 = created;
      if (draft.status !== "todo") {
        try {
          created2 = await updateTask(client, created.id, { version: created.version, status: draft.status });
        } catch {
          /* status patch is best-effort — the task exists in todo; the user can change it */
        }
      }
      // 先行タスク (依存): same-team edges only — the server门番 rejects cross-team; a
      // rejection must not undo the already-created task.
      if (draft.dependsOnIds.length > 0) {
        try {
          await replaceDependencies(client, created.id, { version: created2.version, dependsOnIds: draft.dependsOnIds });
        } catch {
          toast.show({
            kind: "error",
            title: "一部の先行タスクを設定できませんでした",
            description: "タスクは発行済みです。詳細から設定し直せます。",
          });
        }
      }
      // reconcile the temp row with the server task (or drop it if out of lens).
      setTasks((prev) => {
        const withoutTemp = prev.filter((t) => t.id !== tempId);
        return belongs ? [created2, ...withoutTemp] : withoutTemp;
      });
      toast.show({ kind: "success", title: "タスクを発行しました" });
    } catch (e) {
      setTasks((prev) => prev.filter((t) => t.id !== tempId)); // rollback
      toast.show({ kind: "error", title: "発行に失敗しました", description: "もう一度お試しください。" });
      throw e;
    }
  };

  return (
    <section className={styles.myPage} data-testid="fe4-me-tasks">
      <header className={styles.myHeader}>
        <div>
          <h1 className={styles.myTitle}>マイタスク</h1>
          <p className={styles.mySubtitle}>自分に関わるタスクを状態ごとに並べます。カードをドラッグするか「移動」で状態を変えられます。</p>
        </div>
        <Button onClick={() => setCreateOpen(true)} testId="fe4-mytasks-create-open">
          ＋ タスクを発行
        </Button>
      </header>

      <div className={styles.lensTabs} role="tablist" aria-label="表示するタスクの範囲">
        {LENS_TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={lens === t.key}
            title={t.hint}
            className={`${styles.lensTab} ${lens === t.key ? styles.lensTabActive : ""}`}
            onClick={() => setLens(t.key)}
            data-testid={`fe4-mytasks-lens-${t.key}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <MyTasksFilterBar
        value={filter}
        onChange={setFilter}
        onClear={() => setFilter(emptyMyTasksFilter())}
        people={effectivePeople}
        teams={teams}
      />

      <MyTaskKanban
        tasks={visible}
        users={users}
        teamNames={teamNames}
        loading={loading}
        loadError={loadError}
        onRetry={() => void load()}
        onSelect={setSelected}
        onMove={(t, to) => void onMove(t, to)}
        canEdit={canEdit}
      />

      <TaskDetailDialog
        task={selected}
        users={users}
        teamNames={teamNames}
        onClose={() => setSelected(null)}
        onOpenWorkspace={openWorkspace}
      />

      <MyTaskCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        people={createPeople}
        teams={teams}
        parentOptions={parentOptions}
        scopeTasks={scopeTasks}
        onCreate={onCreate}
        currentUserId={currentUserId}
        defaultAssignee={createDefaultAssignee}
      />
    </section>
  );
}
