// イベントの ADR（運営の決定記録）の一覧。状態（下書き・提出済み・確定）で絞れる。
// 作成は canCreate（event:write）のときだけ出す。提出・確定の操作は別 PR。eventId はルート側が渡す。
import { useState } from "react";
import { Badge, Button, EmptyState, ErrorState, PageHeader, SegmentedControl, SkeletonCard, Stack } from "@dub/ui";
import { useAdrs } from "./adrHooks.ts";
import { AdrCreateDrawer } from "./AdrCreateDrawer.tsx";
import { adrLabel, STATUS_LABELS, STATUS_TONES, type AdrItem, type AdrStatus } from "./adrTypes.ts";
import styles from "./adr.module.css";

type Filter = "all" | AdrStatus;
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "すべて" },
  { value: "draft", label: STATUS_LABELS.draft },
  { value: "submitted", label: STATUS_LABELS.submitted },
  { value: "decided", label: STATUS_LABELS.decided },
];

const day = (iso: string | null): string => (iso ? iso.slice(0, 10) : "");

function AdrRow({ adr }: { adr: AdrItem }): JSX.Element {
  const when = adr.decidedAt ?? adr.submittedAt ?? adr.updatedAt;
  return (
    <li className={styles.row} data-testid={`fe2-adr-row-${adr.id}`}>
      <div className={styles.rowHead}>
        <span className={styles.no}>{adrLabel(adr)}</span>
        <Badge tone={STATUS_TONES[adr.status]}>{STATUS_LABELS[adr.status]}</Badge>
        <span className={styles.date}>{day(when)}</span>
      </div>
      <p className={styles.title}>{adr.title}</p>
      {adr.decision && <p className={styles.decision}>{adr.decision}</p>}
    </li>
  );
}

export function AdrListScreen({ eventId, canCreate = false }: { eventId: string; canCreate?: boolean }): JSX.Element {
  const [filter, setFilter] = useState<Filter>("all");
  const [creating, setCreating] = useState(false);
  const list = useAdrs(eventId, filter === "all" ? undefined : filter);
  const items = list.data?.items ?? [];

  return (
    <div className={styles.page}>
      <Stack gap={5} testId="fe2-adr-screen">
        <PageHeader testId="fe2-adr-header" title="決定記録（ADR）" description="運営が決めたことと、その理由の記録です。"
          actions={canCreate ? <Button variant="primary" onClick={() => setCreating(true)} testId="fe2-adr-create-open">決定記録を作る</Button> : undefined}
        />
        <SegmentedControl
          aria-label="状態で絞る"
          testId="fe2-adr-filter"
          value={filter}
          onChange={(v) => setFilter(v as Filter)}
          options={FILTERS}
        />
        {list.isPending ? (
          <SkeletonCard />
        ) : list.isError ? (
          <ErrorState testId="fe2-adr-error" error={{ code: "INTERNAL", message: "決定記録を読み込めませんでした。" }} onRetry={() => void list.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title="決定記録がありません" description="このイベントにはまだ決定記録がありません。" icon="file" />
        ) : (
          <ul className={styles.list} data-testid="fe2-adr-list">
            {items.map((a) => <AdrRow key={a.id} adr={a} />)}
          </ul>
        )}
      </Stack>
      {creating && <AdrCreateDrawer eventId={eventId} onClose={() => setCreating(false)} />}
    </div>
  );
}
