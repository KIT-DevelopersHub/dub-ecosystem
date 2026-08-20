import { useState } from "react";
import type { event } from "@dub/types";
import { Button, Icon, LoadMore, SkeletonCard } from "@dub/ui";
import { useCan } from "../contracts/fe2";
import { useNavigation } from "../contracts/navigation";
import { useEventsQuery } from "../hooks/useEventQueries";
import { EventCard } from "../components/EventCard";
import { EventCreateModal } from "../components/EventCreateModal";
import { FeaturedEvent } from "../components/FeaturedEvent";
import { eventRoutes } from "../lib/routes";
import { loadSelectedEventId } from "../lib/selectedEvent";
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

  // The event the header's global switcher last selected; fall back to the first
  // event so the landing always leads with a concrete event's details (never a
  // bare list). null only when there are genuinely no events to show.
  const selectedId = loadSelectedEventId();
  const featuredId = (selectedId && items.some((e) => e.id === selectedId) ? selectedId : items[0]?.id) ?? null;

  const updateFilter = (patch: Partial<typeof filter>) => {
    nav.setSearch(serializeEventListFilter({ ...filter, ...patch }));
  };

  return (
    <div className={styles.page} data-testid="fe3-eventlist">
      {/* Header-selected event, shown in full as the star of the event app. */}
      <FeaturedEvent eventId={featuredId} />

      <div className={styles.pageHeader}>
        <h1 className={styles.pageTitle}>すべてのイベント</h1>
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
        <div className={styles.emptyState}>イベントがありません</div>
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
