import { Skeleton } from "@dub/ui";
import styles from "./components.module.css";

/**
 * PageSkeleton — first-load placeholder for the detail/settings pages. Mirrors the
 * real page frame (`.page` + `.pageHeader` with a title + right action cluster, then
 * a section title and body lines) so the header lands in place when the fetch
 * resolves — no jump from a flat stack of lines (FRONTEND_GUIDE §5.1).
 */
export function PageSkeleton({ testId }: { testId?: string }) {
  return (
    <div className={styles.page} data-testid={testId} role="status" aria-label="読み込み中">
      <div className={styles.pageHeader}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Skeleton variant="text" width={240} height={28} />
          <Skeleton variant="text" width={96} height={18} />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Skeleton variant="rect" width={120} height={36} />
          <Skeleton variant="rect" width={120} height={36} />
        </div>
      </div>

      <Skeleton variant="text" width="80%" />

      <div style={{ marginTop: 24 }}>
        <Skeleton variant="text" width={120} height={22} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
        <Skeleton variant="text" width="92%" />
        <Skeleton variant="text" width="88%" />
        <Skeleton variant="text" width="60%" />
      </div>
    </div>
  );
}
