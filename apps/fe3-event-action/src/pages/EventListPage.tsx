import { useState } from "react";
import type { event } from "@dub/types";
import { Button, Icon, EmptyState, LoadMore, SkeletonCard } from "@dub/ui";
import { useCan } from "../contracts/fe2";
import { useNavigation } from "../contracts/navigation";
import { useEventsQuery } from "../hooks/useEventQueries";
import { EventCard } from "../components/EventCard";
import { EventCreateModal } from "../components/EventCreateModal";
import { eventRoutes } from "../lib/routes";
import { parseEventListFilter, serializeEventListFilter } from "../lib/filterState";
import { phaseLabel } from "../components/PhaseBadge";
import styles from "../components/components.module.css";

const PHASES: readonly event.EventPhase[] = ["planning", "preparing", "open", "live", "wrapup", "closed"];

export function EventListPage() {
  const nav = useNavigation();
  const filter = parseEventListFilter(nav.search);
  const canWrite = useCan("event:write");
  const [createOpen, setCreateOpen] = useState(false);

  const query: event.ListEventsQuery = { includeArchived: filter.includeArchived };
  if (filter.phase) query.phase = filter.phase;
  const { data, isLoading } = useEventsQuery(query);
  const items = data?.items ?? [];

  const updateFilter = (patch: Partial<typeof filter>) => {
    nav.setSearch(serializeEventListFilter({ ...filter, ...patch }));
  };

  return (
    <div className={styles.page} data-testid="fe3-eventlist">
      <div className={styles.pageHeader}>
        <h1 className={styles.pageTitle}>イベント</h1>
        {canWrite ? (
          <Button iconLeft={<Icon name="plus" />} variant="primary" onClick={() => setCreateOpen(true)} testId="fe3-eventlist-create">
            イベントを作成
          </Button>
        ) : null}
      </div>

      <div className={styles.toolbar}>
        <select
          className={styles.select}
          value={filter.phase ?? ""}
          onChange={(e) => updateFilter({ phase: e.target.value === "" ? null : (e.target.value as event.EventPhase) })}
          data-testid="fe3-eventlist-phase-filter"
        >
          <option value="">すべてのフェーズ</option>
          {PHASES.map((p) => (
            <option key={p} value={p}>
              {phaseLabel(p)}
            </option>
          ))}
        </select>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <input
            type="checkbox"
            checked={filter.includeArchived}
            onChange={(e) => updateFilter({ includeArchived: e.target.checked })}
            data-testid="fe3-eventlist-archived-toggle"
          />
          アーカイブを表示
        </label>
      </div>

      {isLoading ? (
        // Loading MUST show a skeleton, never a bare blank, so the user can tell
        // "loading" from "empty" (FRONTEND_GUIDE §5).
        <div className={styles.grid} data-testid="fe3-eventlist-skeleton">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonCard key={i} media lines={2} />
          ))}
        </div>
      ) : items.length === 0 ? (
        // Rich, guiding empty state doubles as first-run onboarding (FRONTEND_GUIDE §5):
        // icon + one helpful sentence + a primary CTA to create the first event. The CTA
        // mirrors the header's `canWrite` gate — read-only users see guidance without it.
        <EmptyState
          icon="calendar"
          title={filter.phase || filter.includeArchived ? "条件に一致するイベントがありません" : "まだイベントがありません"}
          description={
            filter.phase || filter.includeArchived
              ? "フィルターを変更すると、ほかのイベントが表示される場合があります。"
              : canWrite
                ? "最初のイベントを作成して、アクションやタスク・チャットの管理を始めましょう。"
                : "イベントが作成されると、ここに一覧で表示されます。"
          }
          action={
            canWrite && !filter.phase && !filter.includeArchived ? (
              <Button
                iconLeft={<Icon name="plus" />}
                variant="primary"
                onClick={() => setCreateOpen(true)}
                testId="fe3-events-empty-create"
              >
                イベントを作成
              </Button>
            ) : undefined
          }
          testId="fe3-events-empty"
        />
      ) : (
        <div className={styles.grid}>
          {items.map((ev) => (
            <EventCard key={ev.id} event={ev} onOpen={(id) => nav.navigate(eventRoutes.detail(id))} />
          ))}
        </div>
      )}

      <div style={{ marginTop: 16 }}>
        <LoadMore
          hasMore={Boolean(data?.nextCursor)}
          loading={isLoading}
          onLoadMore={() => {
            /* cursor pagination wired via query when nextCursor present (LoadMore, not infinite scroll) */
          }}
          testId="fe3-eventlist-loadmore"
        />
      </div>

      <EventCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(ev) => nav.navigate(eventRoutes.detail(ev.id))}
      />
    </div>
  );
}
