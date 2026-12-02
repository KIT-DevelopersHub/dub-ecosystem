// 1 回分の編集: 日付・アジェンダ・出欠・決まったこと・宿題。打つたびに画面へ反映し、少し止まったら自動で保存する。
// 「発表モード」は今の下書きをそのままスライドにする。
import { useState } from "react";
import { Button, ConfirmDialog, DatePicker, FormField, Tabs } from "@dub/ui";
import type { teirei } from "@dub/types";
import { isTemp, useRemoveSession, useSessionAutosave, type SaveStatus } from "../teireiHooks.ts";
import { AgendaEditor } from "./AgendaEditor.tsx";
import { AttendanceEditor, DecisionsEditor, HomeworkEditor } from "./RecordEditors.tsx";
import { PresentMode } from "./PresentMode.tsx";
import styles from "../teirei.module.css";

type Tab = "agenda" | "attendance" | "decisions" | "homework";

const STATUS_TEXT: Record<SaveStatus, string> = { saved: "保存済み", pending: "編集中…", saving: "保存中…", error: "保存できませんでした" };

export function SessionEditor({ eventId, meeting, session, canEdit }: {
  eventId: string;
  meeting: teirei.Meeting;
  session: teirei.MeetingSession;
  canEdit: boolean;
}): JSX.Element {
  const { draft, edit, status } = useSessionAutosave(eventId, meeting.id, session);
  const remove = useRemoveSession(eventId, meeting.id);
  const [tab, setTab] = useState<Tab>("agenda");
  const [presenting, setPresenting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const pending = isTemp(session);
  const disabled = !canEdit || pending;
  const c = draft.content;
  const openHomework = c.carriedHomework.filter((h) => !h.done).length + c.homework.filter((h) => !h.done).length;
  const editContent = (fn: (x: teirei.SessionContent) => teirei.SessionContent) => edit((d) => ({ ...d, content: fn(d.content) }));

  return (
    <section className={styles.session} data-testid="fe2-teirei-session" aria-label={`第${session.number}回`}>
      <header className={styles.sessionHead}>
        <h2 className={styles.sessionTitle} data-testid="fe2-teirei-session-title">第{session.number}回</h2>
        <div className={styles.sessionDate}>
          <FormField label="日付" htmlFor="teirei-session-date">
            <DatePicker id="teirei-session-date" value={draft.date} onChange={(date) => date && edit((d) => ({ ...d, date }))} disabled={disabled} testId="fe2-teirei-session-date" />
          </FormField>
        </div>
        <span className={styles.saveStatus} role="status" data-status={status} data-testid="fe2-teirei-save-status">
          {pending ? "作成中…" : STATUS_TEXT[status]}
        </span>
        <div className={styles.sessionActions}>
          <Button onClick={() => setPresenting(true)} testId="fe2-teirei-present-open">発表モード</Button>
          <Button variant="ghost" onClick={() => setConfirming(true)} disabled={disabled} testId="fe2-teirei-session-delete">この回を削除</Button>
        </div>
      </header>
      <Tabs
        testId="fe2-teirei-tabs"
        activeId={tab}
        onChange={(id) => setTab(id as Tab)}
        items={[
          { id: "agenda", label: `アジェンダ (${c.sections.length})` },
          { id: "attendance", label: `出欠 (${c.attendees.filter((a) => a.status === "present" || a.status === "late").length}/${c.attendees.length})` },
          { id: "decisions", label: `決まったこと (${c.decisions.length})` },
          { id: "homework", label: `宿題 (${openHomework})` },
        ]}
      />
      {tab === "agenda" && <AgendaEditor sections={c.sections} disabled={disabled} onChange={(fn) => editContent((x) => ({ ...x, sections: fn(x.sections) }))} />}
      {tab === "attendance" && <AttendanceEditor content={c} disabled={disabled} onChange={editContent} />}
      {tab === "decisions" && <DecisionsEditor content={c} disabled={disabled} onChange={editContent} />}
      {tab === "homework" && <HomeworkEditor content={c} disabled={disabled} onChange={editContent} />}
      {presenting && <PresentMode meeting={meeting} session={{ number: session.number, date: draft.date, content: c }} onClose={() => setPresenting(false)} />}
      <ConfirmDialog
        open={confirming}
        danger
        title={`第${session.number}回を削除しますか`}
        message="この回のアジェンダ・出欠・決まったこと・宿題を削除します。元に戻せません。"
        confirmLabel="削除"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          remove.mutate(session.id);
          setConfirming(false);
        }}
      />
    </section>
  );
}
