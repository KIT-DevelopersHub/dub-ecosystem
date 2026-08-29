// Dark "workspace" sidebar: collapsible sections (Channels / DMs / Events),
// #-prefixed channels, presence dots on DMs, unread = bold name + mention/count
// badge. "New channel" (+) is gated by can("chat:create") upstream via canCreate.
// Slack-style information design — built from @dub/ui + own glyphs, no Slack assets.
import { useState } from "react";
import type { common } from "@dub/types";
import type { Channel, ChannelType } from "../api/contract";
import { groupChannels } from "../lib/channel-group";
import { getPresence, type Presence } from "../lib/presence";
import type { UnreadMap } from "../store/unread";
import styles from "../styles/chat.module.css";

export interface ChannelListProps {
  channels: Channel[];
  unread: UnreadMap;
  activeChannelId: common.ChannelId | null;
  canCreate: boolean;
  workspaceName?: string;
  /** Initial channel fetch in flight → render placeholder rows, not a blank rail. */
  loading?: boolean;
  onSelect: (channelId: common.ChannelId) => void;
  onCreate?: () => void;
}

function Dot({ p }: { p: Presence }) {
  return <span className={`${styles.presenceDot} ${styles[p]}`} aria-hidden />;
}

/** Dark-rail skeleton rows (the shared @dub/ui skeleton is tuned for light
 *  surfaces, so the sidebar uses its own translucent-white shimmer here). */
function ChannelListSkeleton() {
  return (
    <div className={styles.sidebarScroll} role="status" aria-label="読み込み中" data-testid="fe6-channel-list-skeleton">
      {Array.from({ length: 7 }).map((_, i) => (
        <div key={i} className={styles.channelSkeletonRow}>
          <span className={styles.channelSkeletonGlyph} aria-hidden />
          <span className={styles.channelSkeletonName} style={{ width: `${55 + ((i * 13) % 35)}%` }} aria-hidden />
        </div>
      ))}
    </div>
  );
}

export function ChannelList({
  channels,
  unread,
  activeChannelId,
  canCreate,
  workspaceName = "DevHub",
  loading = false,
  onSelect,
  onCreate,
}: ChannelListProps) {
  const groups = groupChannels(channels);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const toggle = (t: ChannelType) => setCollapsed((c) => ({ ...c, [t]: !c[t] }));

  return (
    <nav className={styles.sidebar} aria-label="チャネル一覧" data-testid="fe6-channel-list">
      <div className={styles.workspaceHeader}>
        <span className={styles.workspaceName}>{workspaceName}</span>
        {canCreate && (
          <button
            type="button"
            className={styles.workspaceAction}
            onClick={onCreate}
            data-testid="fe6-channel-create"
            aria-label="チャネルを作成"
            title="チャネルを作成"
          >
            ＋
          </button>
        )}
      </div>

      {loading ? (
        <ChannelListSkeleton />
      ) : channels.length === 0 ? (
        <div className={styles.sidebarEmpty} data-testid="fe6-channel-list-empty">
          <p className={styles.sidebarEmptyText}>チャネルがまだありません。</p>
          {canCreate && (
            <button type="button" className={styles.sidebarEmptyCta} onClick={onCreate} data-testid="fe6-channel-list-empty-create">
              ＋ 最初のチャネルを作成
            </button>
          )}
        </div>
      ) : (
      <div className={styles.sidebarScroll}>
        {groups.map((g) => {
          const isCollapsed = !!collapsed[g.type];
          const isDm = g.type === "dm";
          return (
            <section key={g.type} className={styles.section}>
              <div className={styles.sectionHeader}>
                <button
                  type="button"
                  className={styles.sectionToggle}
                  aria-expanded={!isCollapsed}
                  onClick={() => toggle(g.type)}
                >
                  <span className={`${styles.sectionChevron} ${isCollapsed ? styles.collapsed : ""}`} aria-hidden>
                    ▾
                  </span>
                  {g.label}
                </button>
                {canCreate && !isDm && (
                  <button type="button" className={styles.sectionAdd} onClick={onCreate} aria-label={`${g.label}を追加`} title="追加">
                    ＋
                  </button>
                )}
              </div>

              {!isCollapsed &&
                g.channels.map((c) => {
                  const u = unread[c.id];
                  const count = u?.unreadCount ?? 0;
                  const hasUnread = count > 0;
                  const mentioned = !!u?.mentioned;
                  const isActive = c.id === activeChannelId;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`${styles.channelItem} ${isActive ? styles.active : ""} ${hasUnread ? styles.unread : ""}`}
                      onClick={() => onSelect(c.id)}
                      data-testid="fe6-channel-list-item"
                      data-channel-id={c.id}
                      aria-current={isActive ? "page" : undefined}
                    >
                      <span className={styles.channelGlyph} aria-hidden>
                        {isDm ? (
                          <Dot p={getPresence(c.id)} />
                        ) : c.archived ? (
                          "🗄"
                        ) : c.visibility === "private" ? (
                          "🔒"
                        ) : (
                          "#"
                        )}
                      </span>
                      <span className={styles.channelName}>{c.name}</span>
                      {mentioned ? (
                        <span className={styles.mentionBadge} data-testid="fe6-channel-unread-badge">
                          {count}
                        </span>
                      ) : hasUnread ? (
                        <span className={styles.countBadge} data-testid="fe6-channel-unread-badge">
                          {count}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
            </section>
          );
        })}
      </div>
      )}
    </nav>
  );
}
