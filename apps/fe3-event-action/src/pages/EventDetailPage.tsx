import { Button, Icon } from "@dub/ui";
import { useNavigation, useRouteParams } from "../contracts/navigation";
import { EventContextProvider, useEventContext } from "../context/EventContext";
import { PhaseBadge } from "../components/PhaseBadge";
import { PhaseTransitionControl } from "../components/PhaseTransitionControl";
import { ActionBoard } from "../components/ActionBoard";
import { eventRoutes, chatHref } from "../lib/routes";
import { formatDate, formatDateRange, formatDateTime } from "../lib/formatDate";
import styles from "../components/components.module.css";

function EventDetailInner({ eventId }: { eventId: string }) {
  const nav = useNavigation();
  const { event: ev, actions, permissions } = useEventContext();

  const hasDescription = Boolean(ev.description && ev.description.trim().length > 0);

  return (
    <div className={styles.page} data-testid="fe3-detail">
      {/* ── Hero: the selected event is the star of the screen ─────────────── */}
      <div className={styles.hero} data-testid="fe3-detail-hero">
        <div className={styles.heroTop}>
          <div>
            <h1 className={styles.heroTitle}>{ev.title}</h1>
            <div className={styles.heroMeta}>
              <PhaseBadge phase={ev.phase} testId="fe3-detail-phase-badge" />
              <span className={styles.heroMetaItem}>
                <Icon name="calendar" /> {formatDateRange(ev.startsAt, ev.endsAt)}
              </span>
              <span className={styles.heroMetaItem}>
                <Icon name="check-square" /> アクション {actions.length} 件
              </span>
            </div>
          </div>
          <div className={styles.heroActions}>
            <Button
              iconLeft={<Icon name="check-square" />}
              variant="secondary"
              onClick={() => nav.navigate(eventRoutes.tasks(eventId))}
              testId="fe3-detail-open-tasks"
            >
              タスク・ガント
            </Button>
            <Button
              iconLeft={<Icon name="message-circle" />}
              variant="secondary"
              onClick={() => nav.navigate(chatHref(eventId))}
              testId="fe3-detail-open-chat"
            >
              チャットを開く
            </Button>
            {permissions.write ? (
              <Button
                iconLeft={<Icon name="settings" />}
                variant="ghost"
                onClick={() => nav.navigate(eventRoutes.settings(eventId))}
                testId="fe3-detail-settings"
              >
                設定
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {/* ── 概要 (free-text overview: 説明・会場・連絡先・関連リンク 等) ─────── */}
      <section className={styles.section}>
        <h2 className={styles.sectionHead}>概要</h2>
        {hasDescription ? (
          <div className={styles.description} data-testid="fe3-detail-description">
            {ev.description}
          </div>
        ) : (
          <p className={styles.muted} data-testid="fe3-detail-description-empty">
            概要はまだ登録されていません。設定から追記できます。
          </p>
        )}
      </section>

      {/* ── 開催情報 (structured facts from the event record) ───────────────── */}
      <section className={styles.section}>
        <h2 className={styles.sectionHead}>開催情報</h2>
        <div className={styles.kv} data-testid="fe3-detail-facts">
          <span className={styles.kvLabel}>日程</span>
          <span>{formatDateRange(ev.startsAt, ev.endsAt)}</span>
          <span className={styles.kvLabel}>開始</span>
          <span>{formatDateTime(ev.startsAt)}</span>
          <span className={styles.kvLabel}>終了</span>
          <span>{formatDateTime(ev.endsAt)}</span>
          <span className={styles.kvLabel}>フェーズ</span>
          <span>
            <PhaseBadge phase={ev.phase} />
          </span>
          <span className={styles.kvLabel}>アクション</span>
          <span>{actions.length} 件</span>
          <span className={styles.kvLabel}>作成日</span>
          <span>{formatDate(ev.createdAt)}</span>
          <span className={styles.kvLabel}>最終更新</span>
          <span>{formatDate(ev.updatedAt)}</span>
        </div>
      </section>

      {/* ── フェーズ操作 ───────────────────────────────────────────────────── */}
      <section className={styles.section}>
        <h2 className={styles.sectionHead}>フェーズ</h2>
        <PhaseTransitionControl event={ev} permissions={{ write: permissions.write, admin: permissions.admin }} />
      </section>

      {/* ── アクション ─────────────────────────────────────────────────────── */}
      <section className={styles.section}>
        <h2 className={styles.sectionHead}>アクション</h2>
        <ActionBoard
          eventId={eventId}
          canWrite={permissions.write}
          onOpenAction={(actionId) => nav.navigate(eventRoutes.action(eventId, actionId))}
        />
      </section>
    </div>
  );
}

export function EventDetailPage() {
  const params = useRouteParams();
  const eventId = params.eventId ?? "";
  return (
    <EventContextProvider
      eventId={eventId}
      fallback={<div className={styles.emptyState}>読み込み中…</div>}
      notFound={
        <div className={styles.notFound} data-testid="fe3-detail-notfound">
          イベントが見つかりません。
        </div>
      }
    >
      <EventDetailInner eventId={eventId} />
    </EventContextProvider>
  );
}
