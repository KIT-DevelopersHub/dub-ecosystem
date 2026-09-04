import { Skeleton } from "@dub/ui";
import { ROW_HEIGHT } from "../domain/timeline-axis";
import styles from "../styles/app.module.css";

// Left column width mirrors GanttView's DEFAULT_LEFT_W so the skeleton's task-name
// column lines up with the real gantt's — no horizontal jump on first paint.
const LEFT_W = 264;

/**
 * GanttSkeleton — first-load placeholder for the timeline canvas. Mirrors the real
 * GanttView layout (toolbar strip + left task-name column + right bar lane, rows at
 * ROW_HEIGHT) so when the fetch resolves the rows land in the same place (§5.1).
 */
export function GanttSkeleton({ rows = 8 }: { rows?: number }) {
  // Staggered bar offsets/widths so the lane reads as a gantt, not a flat table.
  const bars = [
    { left: "4%", width: "28%" },
    { left: "18%", width: "34%" },
    { left: "30%", width: "22%" },
    { left: "12%", width: "40%" },
    { left: "44%", width: "26%" },
    { left: "24%", width: "30%" },
    { left: "38%", width: "36%" },
    { left: "8%", width: "24%" },
  ];
  return (
    <div className={styles.ganttSkeleton} data-testid="fe4-gantt-loading" role="status" aria-label="読み込み中">
      <div className={styles.ganttSkelToolbar}>
        <Skeleton variant="text" width={96} />
        <Skeleton variant="text" width={64} />
      </div>
      <div className={styles.ganttSkelBody}>
        <div className={styles.ganttSkelLeft} style={{ width: LEFT_W, flexBasis: LEFT_W }}>
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className={styles.ganttSkelRow} style={{ height: ROW_HEIGHT }}>
              <Skeleton variant="text" width={`${70 - (i % 3) * 12}%`} />
            </div>
          ))}
        </div>
        <div className={styles.ganttSkelRight}>
          {Array.from({ length: rows }).map((_, i) => {
            const b = bars[i % bars.length]!;
            return (
              <div key={i} className={styles.ganttSkelRow} style={{ height: ROW_HEIGHT }}>
                <div className={styles.ganttSkelBar} style={{ marginLeft: b.left, width: b.width }}>
                  <Skeleton variant="rect" width="100%" height={26} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
