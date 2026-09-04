// First-load placeholders for the chat surfaces. Each mirrors the REAL DOM it
// stands in for (same wrapper class, same row structure/height) so when the fetch
// resolves the content lands in the same place — no layout jump (FRONTEND_GUIDE §5.1).
import { Skeleton } from "@dub/ui";
import styles from "../styles/chat.module.css";

/** Sidebar channel-list placeholder: a section header + single-line channel rows
 *  (glyph + name), matching `.channelItem` height/padding — not a 2-line list. */
export function ChannelListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className={styles.section} data-testid="fe6-channel-list-loading" role="status" aria-label="読み込み中">
      <div className={styles.sectionHeader}>
        <Skeleton variant="text" width={88} />
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className={styles.channelItem} aria-hidden>
          <span className={styles.channelGlyph}>
            <Skeleton variant="text" width={12} />
          </span>
          <span className={styles.channelName}>
            <Skeleton variant="text" width={`${68 - (i % 3) * 14}%`} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Message-timeline placeholder: avatar + header + body lines laid out with the real
 *  `.messageRow` grid (40px 1fr) + padding, so bubbles align with real messages. */
export function TimelineSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className={styles.timeline} data-testid="fe6-timeline-loading" role="status" aria-label="読み込み中">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className={styles.messageRow} aria-hidden>
          <div className={styles.avatarCol}>
            <Skeleton variant="circle" width={36} />
          </div>
          <div className={styles.msgBody}>
            <div className={styles.msgHeader}>
              <Skeleton variant="text" width={96} />
              <Skeleton variant="text" width={48} />
            </div>
            <Skeleton variant="text" width={i % 2 === 0 ? "62%" : "44%"} />
          </div>
        </div>
      ))}
    </div>
  );
}
