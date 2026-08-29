import type { task, common } from "@dub/types";
import { Button, EmptyState, SkeletonTable } from "@dub/ui";
import type { UserCache } from "../domain/user-cache";
import { displayName } from "../domain/user-cache";
import { TaskStatusBadge } from "./TaskStatusBadge";
import styles from "../styles/app.module.css";

export interface TaskListViewProps {
  tasks: task.Task[];
  users: UserCache;
  hasMore: boolean;
  onLoadMore: () => void;
  onOpen: (id: common.TaskId) => void;
  loading?: boolean;
  /** taskId -> WBS number label (e.g. "AA-1-1"); absent ⇒ no badge column. */
  numberById?: ReadonlyMap<common.TaskId, string>;
  /** Open the task-create flow from the empty-state CTA. Absent ⇒ no CTA (still shows
   *  the rich empty state). */
  onCreate?: () => void;
  /** Gate the empty-state CTA the same way the toolbar「作成」button is gated
   *  (task:write). false/absent hides the CTA but keeps the explanatory empty state. */
  canCreate?: boolean;
}

/** Table list + cursor "さらに読み込む" (no auto infinite-scroll — FE1 LoadMore). */
export function TaskListView({ tasks, users, hasMore, onLoadMore, onOpen, loading, numberById, onCreate, canCreate }: TaskListViewProps) {
  // Loading is judged FIRST — never flash the empty state while the first page is in
  // flight (FE1 §5): show a table skeleton until rows (or a confirmed empty) arrive.
  if (loading && tasks.length === 0) {
    return (
      <div data-testid="fe4-list-loading">
        <SkeletonTable rows={6} columns={4} />
      </div>
    );
  }

  // Rich empty state doubles as first-run onboarding: icon + what this view is + a
  // primary CTA into the existing create flow (gated like the toolbar button).
  if (tasks.length === 0) {
    return (
      <EmptyState
        icon="list"
        title="タスクがまだありません"
        description="このイベントのタスクはまだ登録されていません。最初のタスクを作成すると、一覧・ボード・ガントに反映されます。"
        testId="fe4-tasks-empty"
        {...(canCreate && onCreate
          ? {
              action: (
                <Button iconLeft={<span aria-hidden>＋</span>} onClick={onCreate} testId="fe4-tasks-empty-create">
                  タスクを作成
                </Button>
              ),
            }
          : {})}
      />
    );
  }

  return (
    <div data-testid="fe4-list-view">
      <table className={styles.table}>
        <thead>
          <tr>
            <th>タイトル</th>
            <th>状態</th>
            <th>担当</th>
            <th>期限</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.id} className={styles.row} onClick={() => onOpen(t.id)} data-testid={`fe4-task-row-${t.id}`}>
              <td>
                {numberById?.get(t.id) && (
                  <span className={styles.tlRowNum} data-testid={`fe4-list-num-${t.id}`}>{numberById.get(t.id)}</span>
                )}
                {numberById?.get(t.id) ? " " : ""}
                {t.title}
              </td>
              <td><TaskStatusBadge status={t.status} /></td>
              <td>{displayName(users, t.assigneeId)}</td>
              <td>{t.dueAt ? t.dueAt.slice(0, 10) : "―"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hasMore && (
        <button className={styles.loadMore} onClick={onLoadMore} disabled={loading} data-testid="fe4-load-more">
          さらに読み込む
        </button>
      )}
    </div>
  );
}
