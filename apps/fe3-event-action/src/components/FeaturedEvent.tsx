// FeaturedEvent — the header-selected event's detail, shown as the STAR at the top of
// the event-app landing. Answers the feedback "詳細が全然載っていない / ヘッダーで選択して
// いるイベントの詳細を出してほしい": open イベント → the current event's name/日程/概要 are
// right there, with one-tap entry into its full hub / tasks / chat. Fetches the same
// GET /events/:id detail the hub uses; loading shows a skeleton (never a blank).
import { Button, Icon } from "@dub/ui";
import { useNavigation } from "../contracts/navigation";
import { useEventDetailQuery } from "../hooks/useEventQueries";
import { PhaseBadge } from "./PhaseBadge";
import { eventRoutes, chatHref } from "../lib/routes";
import { formatDateRange } from "../lib/formatDate";
import styles from "./components.module.css";

function excerpt(text: string | null, max = 180): string {
  if (!text) return "";
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

export function FeaturedEvent({ eventId }: { eventId: string | null }) {
  const nav = useNavigation();
  const { data, isLoading, isError } = useEventDetailQuery(eventId);

  if (!eventId) return null;

  if (isLoading) {
    return (
      <div className={styles.featured} data-testid="fe3-featured-skeleton">
        <div className={styles.skeletonBlock} style={{ height: 14, width: 120, marginBottom: 12 }} />
        <div className={styles.skeletonBlock} style={{ height: 28, width: "60%", marginBottom: 16 }} />
        <div className={styles.skeletonBlock} style={{ height: 14, width: "90%", marginBottom: 8 }} />
        <div className={styles.skeletonBlock} style={{ height: 14, width: "75%" }} />
      </div>
    );
  }

  // Selected event no longer resolvable (deleted / not seeded): stay silent and let the
  // list below carry the screen, rather than showing a scary error at the top.
  if (isError || !data) return null;

  const ev = data;
  const summary = excerpt(ev.description);

  return (
    <div className={styles.featured} data-testid="fe3-featured">
      <span className={styles.featuredEyebrow}>
        <Icon name="calendar" /> 選択中のイベント
      </span>
      <div className={styles.heroTop}>
        <div>
          <h2 className={styles.heroTitle} data-testid="fe3-featured-title">
            {ev.title}
          </h2>
          <div className={styles.heroMeta}>
            <PhaseBadge phase={ev.phase} />
            <span className={styles.heroMetaItem}>
              <Icon name="calendar" /> {formatDateRange(ev.startsAt, ev.endsAt)}
            </span>
            <span className={styles.heroMetaItem}>
              <Icon name="check-square" /> アクション {ev.actions.length} 件
            </span>
          </div>
        </div>
        <div className={styles.heroActions}>
          <Button
            iconLeft={<Icon name="chevron-right" />}
            variant="primary"
            onClick={() => nav.navigate(eventRoutes.detail(ev.id))}
            testId="fe3-featured-open-detail"
          >
            詳細を開く
          </Button>
          <Button
            iconLeft={<Icon name="check-square" />}
            variant="secondary"
            onClick={() => nav.navigate(eventRoutes.tasks(ev.id))}
            testId="fe3-featured-open-tasks"
          >
            タスク・ガント
          </Button>
          <Button
            iconLeft={<Icon name="message-circle" />}
            variant="secondary"
            onClick={() => nav.navigate(chatHref(ev.id))}
            testId="fe3-featured-open-chat"
          >
            チャット
          </Button>
        </div>
      </div>
      {summary ? (
        <p className={styles.description} style={{ marginTop: "var(--dub-space-4)" }} data-testid="fe3-featured-summary">
          {summary}
        </p>
      ) : null}
    </div>
  );
}
