// NotificationListItem — one inbox row. Click marks read + navigates to the
// resolved linkUrl (FE5 §2-2, test 8). Unread rows carry a dot + aria state.

import type { KeyboardEvent, ReactNode } from "react";
import { Badge } from "@dub/ui";
import type { InboxItem } from "../contracts/notification-api";
import { NotificationTypeLabel } from "./NotificationTypeLabel";
import { resolveTypeDisplay } from "../lib/type-dictionary";
import { formatRelativeTime } from "../lib/relative-time";
import styles from "./NotificationListItem.module.css";

export interface NotificationListItemProps {
  item: InboxItem;
  onActivate: (item: InboxItem) => void;
}

// The human sender behind a notification (feedback submitter etc.): the resolved
// display name when identity supplied one, otherwise the raw actor id, otherwise null
// (no actor). Lets the row + detail dialog show "誰から" instead of an opaque id.
export function itemActorName(item: InboxItem): string | null {
  return item.actorName ?? item.actorId ?? null;
}

// Derive the in-app link target from the item's resource fields.
export function itemLinkUrl(item: InboxItem): string | null {
  if (!item.resourceType || !item.resourceId) return null;
  switch (item.resourceType) {
    case "task":
      return `/tasks/${item.resourceId}`;
    case "event":
      return `/events/${item.resourceId}`;
    case "file":
      return `/files/${item.resourceId}`;
    default:
      return null;
  }
}

export function NotificationListItem(props: NotificationListItemProps): ReactNode {
  const { item, onActivate } = props;
  const unread = item.readAt === null;
  const sender = itemActorName(item);
  const isRelease = resolveTypeDisplay(item.type).group === "release";
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate(item);
    }
  };
  return (
    <button
      type="button"
      className={`${styles.item} ${unread ? styles.unread : ""}`}
      data-testid={`fe5-inbox-item-${item.id}`}
      data-unread={unread}
      aria-label={`${unread ? "Unread. " : ""}${item.title}`}
      onClick={() => onActivate(item)}
      onKeyDown={onKeyDown}
    >
      {unread ? <span className={styles.dot} data-testid="fe5-inbox-unread-dot" aria-hidden="true" /> : null}
      <div className={styles.body}>
        <div className={styles.title}>{item.title}</div>
        <div className={styles.snippet}>{item.body}</div>
        <div className={styles.meta}>
          {isRelease ? (
            <Badge tone="brand" testId="fe5-inbox-release-badge">
              🎉 新機能
            </Badge>
          ) : (
            <NotificationTypeLabel type={item.type} />
          )}
          {sender ? (
            <span className={styles.sender} data-testid="fe5-inbox-item-sender">差出人: {sender}</span>
          ) : null}
          <span>{formatRelativeTime(item.createdAt)}</span>
        </div>
      </div>
    </button>
  );
}
