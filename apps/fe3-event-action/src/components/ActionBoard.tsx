import { useMemo, useState } from "react";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { common, event } from "@dub/types";
import { Icon, Button, SkeletonList } from "@dub/ui";
import { ActionCard } from "./ActionCard";
import { ActionCreateModal } from "./ActionCreateModal";
import { useActionRegistry } from "../context/ApiContext";
import { useActionsQuery } from "../hooks/useEventQueries";
import { useUpdateAction } from "../hooks/useEventMutations";
import { computeReorder } from "../lib/sortOrder";
import styles from "./components.module.css";

function SortableActionRow({
  action,
  canWrite,
  onOpen,
}: {
  action: event.DubAction;
  canWrite: boolean;
  onOpen?: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: action.id,
    disabled: !canWrite,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };
  return (
    <div ref={setNodeRef} style={style}>
      <div className={styles.actionRow}>
        {canWrite ? (
          <span className={styles.dragHandle} {...attributes} {...listeners} data-testid={`fe3-actionboard-drag-${action.id}`}>
            <Icon name="menu" aria-label="ドラッグして並べ替え" />
          </span>
        ) : null}
        <div style={{ flex: 1 }}>
          <ActionCard action={action} onOpen={onOpen} />
        </div>
      </div>
    </div>
  );
}

export function ActionBoard({
  eventId,
  canWrite,
  onOpenAction,
}: {
  eventId: common.EventId;
  canWrite: boolean;
  onOpenAction?: (actionId: string) => void;
}) {
  const [kindFilter, setKindFilter] = useState<string>("");
  // Always load the whole list and filter here, so the kind options come from every
  // action (#934) and the cache key matches the optimistic update's key.
  const query = useActionsQuery(eventId);
  const update = useUpdateAction(eventId);
  const [createOpen, setCreateOpen] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const allItems = useMemo(() => query.data?.items ?? [], [query.data]);
  const kinds = useMemo(() => [...new Set(allItems.map((a) => a.kind))], [allItems]);
  const items = useMemo(
    () => (kindFilter ? allItems.filter((a) => a.kind === kindFilter) : allItems),
    [allItems, kindFilter],
  );
  const registry = useActionRegistry();
  const kindOptions = useMemo(() => {
    const labelled = kinds.map((kind) => ({ kind, label: registry.resolve(kind).label }));
    // Unknown kinds share the generic label; add the kind so the options stay distinct.
    return labelled.map(({ kind, label }) => ({
      kind,
      label: labelled.filter((o) => o.label === label).length > 1 ? `${label}（${kind}）` : label,
    }));
  }, [kinds, registry]);

  const onDragEnd = (e: DragEndEvent) => {
    const overId = e.over?.id;
    if (!overId || e.active.id === overId) return;
    // Visual order after the move (for optimistic display consistency).
    const ordered = arrayMove(
      items,
      items.findIndex((i) => i.id === e.active.id),
      items.findIndex((i) => i.id === overId),
    );
    void ordered; // arrayMove result is implied by the sortOrder PATCH below.
    const result = computeReorder(items, String(e.active.id), String(overId));
    if (!result) return;
    const moved = items.find((i) => i.id === result.id);
    if (!moved) return;
    if (result.needsNormalization) {
      // Gap exhausted: ask the server to normalize by refetching (server re-stripes).
      void query.refetch();
      return;
    }
    update.mutate({ actionId: moved.id, req: { version: moved.version, sortOrder: result.sortOrder } });
  };

  return (
    <div data-testid="fe3-actionboard">
      <div className={styles.toolbar}>
        <select
          className={styles.select}
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
          data-testid="fe3-actionboard-kind-filter"
        >
          <option value="">すべての種別</option>
          {kindOptions.map((o) => (
            <option key={o.kind} value={o.kind}>
              {o.label}
            </option>
          ))}
        </select>
        <span className={styles.spacer} />
        {canWrite ? (
          <Button iconLeft={<Icon name="plus" />} variant="primary" onClick={() => setCreateOpen(true)} testId="fe3-actionboard-create">
            アクションを追加
          </Button>
        ) : null}
      </div>

      {query.isLoading ? (
        // Loading MUST show a skeleton, never a bare blank, so the user can tell
        // "loading" from "empty" (FRONTEND_GUIDE §5).
        <div className={styles.board} data-testid="fe3-actionboard-skeleton">
          <SkeletonList rows={5} />
        </div>
      ) : items.length === 0 ? (
        <div className={styles.emptyState}>アクションがありません</div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((a) => a.id)} strategy={verticalListSortingStrategy}>
            <div className={styles.board}>
              {items.map((a) => (
                <SortableActionRow key={a.id} action={a} canWrite={canWrite} onOpen={onOpenAction} />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      <ActionCreateModal
        eventId={eventId}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        knownKinds={kinds}
      />
    </div>
  );
}
