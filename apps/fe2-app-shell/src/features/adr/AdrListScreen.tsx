// イベントの ADR（運営の決定記録）の一覧。状態（下書き・提出済み・確定）で絞れる。
// 作成・提出は canCreate（event:write）のときだけ出す。確定・差し戻しは承認者本人（か identity:admin）に出す（viewer）。eventId はルート側が渡す。
import { useState } from "react";
import { Badge, Button, EmptyState, ErrorState, PageHeader, SegmentedControl, SkeletonCard, Stack } from "@dub/ui";
import { useAdrApprovers, useAdrs, useApproveAdr, useRejectAdr, useSubmitAdr } from "./adrHooks.ts";
import { ApiError } from "../../lib/api-client.tsx";
import { AdrCreateDrawer } from "./AdrCreateDrawer.tsx";
import { AdrDecidePanel } from "./AdrDecidePanel.tsx";
import { AdrSubmitDialog } from "./AdrSubmitDialog.tsx";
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

export interface AdrViewer { id: string; isIdentityAdmin: boolean }

function AdrRow({ adr, viewer, canSubmit, onSubmit, onApprove, onReturn }: {
  adr: AdrItem;
  viewer: AdrViewer | undefined;
  canSubmit: boolean;
  onSubmit: (adr: AdrItem) => void;
  onApprove: (adr: AdrItem) => Promise<void>;
  onReturn: (input: { adr: AdrItem; reason: string }) => Promise<void>;
}): JSX.Element {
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
      {canSubmit && viewer && adr.status === "draft" && adr.authorId === viewer.id ? (
        <Button variant="secondary" onClick={() => onSubmit(adr)} testId={`fe2-adr-submit-open-${adr.id}`}>提出する</Button>
      ) : null}
      {viewer ? <AdrDecidePanel adr={adr} user={viewer} onApprove={onApprove} onReturn={onReturn} /> : null}
    </li>
  );
}

export function AdrListScreen({ eventId, canCreate = false, viewer }: { eventId: string; canCreate?: boolean; viewer?: AdrViewer }): JSX.Element {
  const [filter, setFilter] = useState<Filter>("all");
  const [creating, setCreating] = useState(false);
  const list = useAdrs(eventId, filter === "all" ? undefined : filter);
  const items = list.data?.items ?? [];
  const [submitting, setSubmitting] = useState<AdrItem | null>(null);
  const approvers = useAdrApprovers(submitting !== null);
  const submit = useSubmitAdr(eventId);
  const approve = useApproveAdr(eventId);
  const reject = useRejectAdr(eventId);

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
            {items.map((a) => (
              <AdrRow
                key={a.id}
                adr={a}
                viewer={viewer}
                canSubmit={canCreate}
                onSubmit={setSubmitting}
                onApprove={async (x) => { await approve.mutateAsync({ adrId: x.id, input: { version: x.version } }); }}
                onReturn={async ({ adr: x, reason }) => { await reject.mutateAsync({ adrId: x.id, input: { version: x.version, reason } }); }}
              />
            ))}
          </ul>
        )}
      </Stack>
      <AdrSubmitDialog
        adr={submitting}
        approvers={approvers.data ?? []}
        approversError={approvers.isError ? (approvers.error instanceof ApiError && approvers.error.status === 403 ? "forbidden" : "failed") : null}
        onSubmit={async ({ adr: x, approverId }) => { await submit.mutateAsync({ adrId: x.id, input: { version: x.version, approverId } }); }}
        onClose={() => setSubmitting(null)}
      />
      {creating && <AdrCreateDrawer eventId={eventId} onClose={() => setCreating(false)} />}
    </div>
  );
}
