import { Skeleton } from "@dub/ui";
import type { task, common } from "@dub/types";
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
}

/** Table list + cursor "さらに読み込む" (no auto infinite-scroll — FE1 LoadMore). */
export function TaskListView({ tasks, users, hasMore, onLoadMore, onOpen, loading, numberById }: TaskListViewProps) {
  // Initial fetch (loading + nothing yet): skeleton the table, never a bare blank (§5.1).
  // Render the REAL <table> shell (same classes/columns/thead) so the skeleton rows sit
  // exactly where the data rows will — no layout jump when the fetch resolves.
  if (loading && tasks.length === 0) {
    return (
      <div data-testid="fe4-list-loading" role="status" aria-label="読み込み中">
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
            {Array.from({ length: 6 }).map((_, i) => (
              <tr key={i} className={styles.row}>
                <td><Skeleton variant="text" width="70%" /></td>
                <td><Skeleton variant="text" width={64} /></td>
                <td><Skeleton variant="text" width="50%" /></td>
                <td><Skeleton variant="text" width={72} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
