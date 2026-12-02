// 定例 Meeting: イベントの中のアプリ。ヘッダーで選んでいるイベントの定例 (毎週◯曜 何時) を選び、その回 (第N回) を開いて
// アジェンダ・出欠・決まったこと・宿題を書く。「次の回を作る」で一番新しい回をコピーして次の回を作る (毎週のスライドのコピーの置き換え)。
import { useState } from "react";
import { Button, EmptyState, ErrorState, IconButton, PageHeader, SegmentedControl, Select, Skeleton, SkeletonCard, Stack } from "@dub/ui";
import { teirei } from "@dub/types";
import { useCurrentEventId } from "@dub/fe3-event-action";
import { useAppCapability } from "../../auth/AuthProvider.tsx";
import { useEventTitle } from "../../lib/eventTarget.tsx";
import { isTemp, useCreateNextSession, useMeetings, useSessions } from "./teireiHooks.ts";
import { MeetingDrawer } from "./parts/MeetingDrawer.tsx";
import { SessionEditor } from "./parts/SessionEditor.tsx";
import styles from "./teirei.module.css";

const LAST = "__last__";

function scheduleText(m: teirei.Meeting): string {
  return [`毎週${teirei.WEEKDAY_LABELS[m.weekday] ?? ""}曜 ${m.startTime}`, m.location].filter(Boolean).join(" ・ ");
}

function MeetingBody({ eventId, meeting, canEdit, onEdit }: { eventId: string; meeting: teirei.Meeting; canEdit: boolean; onEdit: () => void }): JSX.Element {
  const sessions = useSessions(eventId, meeting.id);
  const next = useCreateNextSession(eventId, meeting);
  // null = 一番新しい回 (次の回を作った直後もそれが開く)。
  const [selected, setSelected] = useState<string | null>(null);
  const items = sessions.data?.items ?? [];
  const session = items.find((s) => s.id === selected) ?? items[0] ?? null;
  const pendingMeeting = isTemp(meeting);

  return (
    <Stack gap={5}>
      <section className={styles.meetingBar} data-testid={`fe2-teirei-meeting-${meeting.id}`} aria-label={meeting.title}>
        <div className={styles.meetingInfo}>
          <h2 className={styles.meetingTitle}>{meeting.title}</h2>
          <p className={styles.note}>
            {scheduleText(meeting)}
            {meeting.url && (
              <>
                {" ・ "}
                <a href={meeting.url} target="_blank" rel="noreferrer" className={styles.link}>オンラインで参加</a>
              </>
            )}
          </p>
        </div>
        {canEdit && <IconButton name="settings" aria-label={`${meeting.title}の設定`} onClick={onEdit} disabled={pendingMeeting} testId="fe2-teirei-meeting-edit" />}
      </section>
      {pendingMeeting || sessions.isPending ? (
        <div data-testid="fe2-teirei-session-skeleton" className={styles.sessionSkeleton}>
          <Skeleton height={40} />
          <SkeletonCard lines={6} />
        </div>
      ) : sessions.isError ? (
        <ErrorState testId="fe2-teirei-session-error" error={{ code: "INTERNAL", message: "回を読み込めませんでした。" }} onRetry={() => void sessions.refetch()} />
      ) : (
        <>
          <div className={styles.sessionPicker}>
            {items.length > 0 && (
              <div className={styles.sessionSelect}>
                <Select
                  id="teirei-session-select"
                  testId="fe2-teirei-session-select"
                  value={session?.id ?? null}
                  onChange={(id) => setSelected(id)}
                  options={items.map((s) => ({ value: s.id, label: `第${s.number}回 ${teirei.formatSessionDate(s.date)}` }))}
                />
              </div>
            )}
            <Button
              onClick={() => {
                setSelected(null);
                next.mutate({});
              }}
              disabled={!canEdit || next.isPending}
              testId="fe2-teirei-next"
            >
              {items.length > 0 ? "次の回を作る（前の回をコピー）" : "第1回を作る"}
            </Button>
          </div>
          {session ? (
            <SessionEditor key={session.id} eventId={eventId} meeting={meeting} session={session} canEdit={canEdit} />
          ) : (
            <EmptyState title="まだ回がありません" description="「第1回を作る」で、全体定例のアジェンダ (連絡事項・要望と返答・各チームの進捗 …) が入った回を作ります。" icon="calendar" />
          )}
        </>
      )}
    </Stack>
  );
}

export function TeireiScreen(): JSX.Element {
  const { canEdit, readOnly } = useAppCapability("teirei");
  const eventId = useCurrentEventId();
  const eventTitle = useEventTitle(eventId);
  const list = useMeetings(eventId);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<teirei.Meeting | "new" | null>(null);
  const meetings = list.data?.items ?? [];
  // LAST = 作ったばかりの定例 (一覧の最後・仮 id から本物の id に替わっても追える)。
  const meeting = (selected === LAST ? meetings[meetings.length - 1] : meetings.find((m) => m.id === selected)) ?? meetings[0] ?? null;

  return (
    <div className={styles.page}>
      <Stack gap={6} testId="fe2-teirei-screen">
        <PageHeader
          testId="fe2-teirei-header"
          title="定例 Meeting"
          description={`${eventTitle ? `${eventTitle} の` : "このイベントの"}定例です。回ごとにアジェンダ・出欠・決まったこと・宿題をまとめ、発表モードでそのまま投影できます。`}
          actions={<Button variant="secondary" onClick={() => setEditing("new")} disabled={!canEdit || eventId === null} testId="fe2-teirei-create">定例を作成</Button>}
        />
        {readOnly && <p className={styles.note}>閲覧のみの権限です。作成・編集はできません。</p>}
        {eventId === null ? (
          <EmptyState testId="fe2-teirei-no-event" title="イベントを選んでください" description="定例 Meeting はイベントの中のアプリです。上の「イベントを選択」でイベントを選ぶと、そのイベントの定例が表示されます。" icon="calendar" />
        ) : list.isPending ? (
          <div data-testid="fe2-teirei-skeleton" className={styles.sessionSkeleton}>
            <SkeletonCard lines={2} />
            <SkeletonCard lines={6} />
          </div>
        ) : list.isError ? (
          <ErrorState testId="fe2-teirei-error" error={{ code: "INTERNAL", message: "定例を読み込めませんでした。" }} onRetry={() => void list.refetch()} />
        ) : meeting === null ? (
          <EmptyState
            testId="fe2-teirei-empty"
            title="定例がありません"
            description="「定例を作成」で、曜日・時刻・場所と最初の回を決めます。"
            icon="users"
            action={canEdit ? <Button onClick={() => setEditing("new")}>定例を作成</Button> : undefined}
          />
        ) : (
          <>
            {meetings.length > 1 && (
              <SegmentedControl
                aria-label="定例を選ぶ"
                testId="fe2-teirei-meeting-switch"
                value={meeting.id}
                onChange={setSelected}
                options={meetings.map((m) => ({ value: m.id, label: m.title, testId: `fe2-teirei-meeting-tab-${m.id}` }))}
              />
            )}
            <MeetingBody key={meeting.id} eventId={eventId} meeting={meeting} canEdit={canEdit} onEdit={() => setEditing(meeting)} />
          </>
        )}
      </Stack>
      {editing && eventId !== null && (
        <MeetingDrawer
          key={editing === "new" ? "new" : editing.id}
          eventId={eventId}
          meeting={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onCreated={() => setSelected(LAST)}
        />
      )}
    </div>
  );
}
