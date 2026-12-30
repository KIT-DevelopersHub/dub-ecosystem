// 定例 Meeting: カレンダー > ミーティング で作った繰り返しの定例を一覧にし、回 (日付) ごとに Drive の
// 「議事録」(Google ドキュメント)・「資料」(Google スライド) を作る・紐付けて埋め込みで見る。中身は Drive にだけあり、
// 編集は「Google で開く」。定例そのものはカレンダーで作る (ここでは作らない)。
import { useState } from "react";
import { Badge, EmptyState, ErrorState, IconButton, PageHeader, SegmentedControl, Select, SkeletonCard, Stack, Tabs } from "@dub/ui";
import { teirei } from "@dub/types";
import { useAppCapability } from "../../auth/AuthProvider.tsx";
import { useTeirei } from "./teireiHooks.ts";
import { AgendaPanel } from "./parts/AgendaPanel.tsx";
import { DocPanel } from "./parts/DocPanel.tsx";
import { MeetRecordPanel } from "./parts/MeetRecordPanel.tsx";
import { SettingsDrawer } from "./parts/SettingsDrawer.tsx";
import styles from "./teirei.module.css";

const jstToday = (): string => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

/** 開いた時の回: 今日以降で一番近い回 (資料を準備する回)。無ければ一番新しい回。 */
function defaultOccurrence(occ: readonly teirei.TeireiOccurrence[]): teirei.TeireiOccurrence | null {
  const today = jstToday();
  const upcoming = occ.filter((o) => o.date >= today);
  return upcoming[upcoming.length - 1] ?? occ[0] ?? null;
}

const marks = (o: teirei.TeireiOccurrence): string =>
  [o.minutes ? "議事録" : "", o.slides ? "資料" : ""].filter(Boolean).join("・") || "未作成";

function MeetingBody({ meeting, canEdit, onSettings }: { meeting: teirei.TeireiMeeting; canEdit: boolean; onSettings: () => void }): JSX.Element {
  const [selected, setSelected] = useState<string | null>(null);
  const [kind, setKind] = useState<teirei.DocKind>("slides");
  const occurrence = meeting.occurrences.find((o) => o.date === selected) ?? defaultOccurrence(meeting.occurrences);
  const today = jstToday();

  return (
    <Stack gap={5}>
      <section className={styles.meetingBar} data-testid={`fe2-teirei-meeting-${meeting.id}`} aria-label={meeting.title}>
        <div className={styles.meetingInfo}>
          <h2 className={styles.meetingTitle}>{meeting.title}</h2>
          <p className={styles.note}>
            {teirei.scheduleLabel(meeting)} ・ {meeting.targetName}
            {meeting.htmlLink && (
              <>
                {" ・ "}
                <a href={meeting.htmlLink} target="_blank" rel="noreferrer" className={styles.link}>カレンダーで開く</a>
              </>
            )}
            {meeting.meetUrl && (
              <>
                {" ・ "}
                <a href={meeting.meetUrl} target="_blank" rel="noreferrer" className={styles.link}>Meet</a>
              </>
            )}
          </p>
        </div>
        {canEdit && <IconButton name="settings" aria-label={`${meeting.title}の設定（テンプレート・置き場）`} onClick={onSettings} testId="fe2-teirei-settings-open" />}
      </section>
      {occurrence === null ? (
        <EmptyState title="回がありません" description="この定例には、表示できる期間に回がありません。" icon="calendar" />
      ) : (
        <>
          <div className={styles.picker}>
            <div className={styles.pickerSelect}>
              <Select
                id="teirei-occurrence"
                testId="fe2-teirei-occurrence"
                value={occurrence.date}
                onChange={setSelected}
                options={meeting.occurrences.map((o) => ({ value: o.date, label: `${teirei.formatDate(o.date)}${o.date === today ? "（今日）" : ""} ― ${marks(o)}` }))}
              />
            </div>
            {occurrence.date >= today && <Badge tone="info">{occurrence.date === today ? "今日" : "これから"}</Badge>}
          </div>
          <AgendaPanel key={`agenda-${occurrence.date}`} meeting={meeting} occurrence={occurrence} canEdit={canEdit} />
          <Tabs
            testId="fe2-teirei-kind-tabs"
            activeId={kind}
            onChange={(id) => setKind(id as teirei.DocKind)}
            items={teirei.DOC_KINDS.map((k) => ({ id: k, label: `${teirei.DOC_KIND_LABELS[k]}${occurrence[k] ? "" : "（未作成）"}` }))}
          />
          <DocPanel key={`${occurrence.date}-${kind}`} meeting={meeting} occurrence={occurrence} kind={kind} canEdit={canEdit} />
          <MeetRecordPanel key={`record-${occurrence.date}`} meeting={meeting} occurrence={occurrence} />
        </>
      )}
    </Stack>
  );
}

export function TeireiScreen(): JSX.Element {
  const { canEdit, readOnly } = useAppCapability("teirei");
  const list = useTeirei();
  const [selected, setSelected] = useState<string | null>(null);
  const [settingsOf, setSettingsOf] = useState<teirei.TeireiMeeting | null>(null);
  const meetings = list.data?.items ?? [];
  const meeting = meetings.find((m) => m.id === selected) ?? meetings[0] ?? null;

  return (
    <div className={styles.page}>
      <Stack gap={6} testId="fe2-teirei-screen">
        <PageHeader
          testId="fe2-teirei-header"
          title="定例 Meeting"
          description="カレンダーで作った繰り返しの定例を、回ごとに「議事録」と「資料」にまとめます。ファイルは Google Drive にあり、ここでは埋め込みで見て、編集は Google で開きます。"
        />
        {readOnly && <p className={styles.note}>閲覧のみの権限です。ファイルの作成・紐付けはできません。</p>}
        {list.isPending ? (
          <div data-testid="fe2-teirei-skeleton" className={styles.skeleton}>
            <SkeletonCard lines={2} />
            <SkeletonCard media lines={4} />
          </div>
        ) : list.isError ? (
          <ErrorState testId="fe2-teirei-error" error={{ code: "INTERNAL", message: "定例を読み込めませんでした。" }} onRetry={() => void list.refetch()} />
        ) : (
          <>
            {list.data.account.email === null && (
              <p className={styles.warning} role="status" data-testid="fe2-teirei-no-account">
                Google アカウントが繋がっていないため、Drive にファイルを作れません。Drive共有 &gt; 設定 で繋いでください。
              </p>
            )}
            {meeting === null ? (
              <EmptyState
                testId="fe2-teirei-empty"
                title="繰り返しの定例がありません"
                description="カレンダー > ミーティング で「毎週」などの繰り返しのミーティングを作ると、ここに並びます。"
                icon="calendar"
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
                <MeetingBody key={meeting.id} meeting={meeting} canEdit={canEdit} onSettings={() => setSettingsOf(meeting)} />
              </>
            )}
          </>
        )}
      </Stack>
      {settingsOf && <SettingsDrawer key={settingsOf.id} meeting={settingsOf} onClose={() => setSettingsOf(null)} />}
    </div>
  );
}
