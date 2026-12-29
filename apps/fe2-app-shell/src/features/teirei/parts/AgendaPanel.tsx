// 議題欄: その回の議題を並べ、「進行する」で 1 つずつ進める。進行中の議題にスライドのページ ID があれば、
// 紐付いた資料の そのページを下に埋め込む (定例をこの画面だけで進められる)。保存は議題を丸ごと置き換える 1 本の API。
import { useState } from "react";
import { Badge, Button, EmptyState, Form, FormField, SkeletonCard, TextField } from "@dub/ui";
import { teirei } from "@dub/types";
import { useAgenda, useSaveAgenda } from "../teireiHooks.ts";
import { DocPreview } from "./DocPreview.tsx";
import styles from "../teirei.module.css";

type Item = teirei.UpdateAgendaRequest["items"][number];

const STATUS_LABEL: Record<teirei.AgendaStatus, string> = { todo: "これから", doing: "進行中", done: "完了" };
const TONE: Record<teirei.AgendaStatus, "neutral" | "info" | "success"> = { todo: "neutral", doing: "info", done: "success" };

const toRequest = (i: teirei.AgendaItem): Item => ({ id: i.id, title: i.title, minutes: i.minutes, slidePageId: i.slidePageId, status: i.status });

export function AgendaPanel({ meeting, occurrence, canEdit }: { meeting: teirei.TeireiMeeting; occurrence: teirei.TeireiOccurrence; canEdit: boolean }): JSX.Element {
  const agenda = useAgenda(meeting.id, occurrence.date);
  const save = useSaveAgenda(meeting.id, occurrence.date);
  const [title, setTitle] = useState("");
  const [minutes, setMinutes] = useState("");
  const [page, setPage] = useState("");

  if (agenda.isPending) return <SkeletonCard lines={3} />;
  if (agenda.isError) {
    return (
      <p className={styles.warning} role="status" data-testid="fe2-teirei-agenda-error">
        議題を読み込めませんでした。<Button variant="ghost" size="sm" onClick={() => void agenda.refetch()}>再読み込み</Button>
      </p>
    );
  }

  const items = agenda.data.items;
  const current = items.find((i) => i.status === "doing") ?? null;
  const slides = occurrence.slides;
  const put = (next: Item[]) => save.mutate(next);
  const setStatus = (id: string, status: teirei.AgendaStatus) =>
    // 進行中は 1 件だけ: 1 つを進行中にしたら、ほかの進行中は「これから」に戻す。
    put(items.map((i) => ({ ...toRequest(i), status: i.id === id ? status : status === "doing" && i.status === "doing" ? "todo" : i.status })));
  const nextTodo = items.find((i) => i.status === "todo") ?? null;
  const minutesNum = minutes.trim() === "" ? null : Number(minutes);
  const minutesOk = minutesNum === null || (Number.isInteger(minutesNum) && minutesNum >= 0 && minutesNum <= 1440);
  const canAdd = canEdit && title.trim().length > 0 && minutesOk && items.length < teirei.AGENDA_MAX_ITEMS;

  return (
    <div className={styles.agenda} data-testid="fe2-teirei-agenda">
      <h3 className={styles.emptyTitle}>議題</h3>
      {items.length === 0 ? (
        <EmptyState title="この回の議題はまだありません" description={canEdit ? "下の欄から議題を足すと、ここで進行できます。" : "議題が入るとここに並びます。"} icon="calendar" />
      ) : (
        <ol className={styles.agendaList}>
          {items.map((i) => (
            <li key={i.id} className={styles.agendaItem} data-status={i.status} data-testid={`fe2-teirei-agenda-item-${i.id}`}>
              <div>
                <p className={styles.agendaTitle}>{i.title}</p>
                <p className={styles.note}>
                  <Badge tone={TONE[i.status]}>{STATUS_LABEL[i.status]}</Badge>
                  {i.minutes !== null && ` ・ ${i.minutes} 分`}
                  {i.slidePageId && " ・ スライドあり"}
                </p>
              </div>
              {canEdit && (
                <div className={styles.agendaActions}>
                  {i.status !== "doing" && (
                    <Button size="sm" variant="secondary" onClick={() => setStatus(i.id, "doing")} testId={`fe2-teirei-agenda-start-${i.id}`}>進行する</Button>
                  )}
                  {i.status === "doing" && (
                    <Button size="sm" onClick={() => setStatus(i.id, "done")} testId={`fe2-teirei-agenda-done-${i.id}`}>完了</Button>
                  )}
                  {i.status === "done" && (
                    <Button size="sm" variant="ghost" onClick={() => setStatus(i.id, "todo")} testId={`fe2-teirei-agenda-reopen-${i.id}`}>戻す</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => put(items.filter((x) => x.id !== i.id).map(toRequest))} testId={`fe2-teirei-agenda-remove-${i.id}`}>削除</Button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {canEdit && current === null && nextTodo && items.length > 0 && (
        <div>
          <Button onClick={() => setStatus(nextTodo.id, "doing")} testId="fe2-teirei-agenda-next">次の議題を進行する</Button>
        </div>
      )}
      {current?.slidePageId && slides && (
        <div className={styles.panel} data-testid="fe2-teirei-agenda-slide">
          <p className={styles.note}>進行中：{current.title}（資料のこのページ）</p>
          <DocPreview doc={slides} pending={slides.fileId.startsWith("tmp_")} pageId={current.slidePageId} />
        </div>
      )}
      {current?.slidePageId && !slides && <p className={styles.note}>この議題のスライドを出すには、先に「資料」を作る・紐付けてください。</p>}
      {canEdit && (
        <Form
          onSubmit={() => {
            if (!canAdd) return;
            put([...items.map(toRequest), { title: title.trim(), minutes: minutesNum, slidePageId: page.trim() || null }]);
            setTitle("");
            setMinutes("");
            setPage("");
          }}
        >
          <div className={styles.agendaForm}>
            <FormField label="議題" htmlFor="teirei-agenda-title">
              <TextField id="teirei-agenda-title" value={title} onChange={setTitle} placeholder="例: 今週の報告" testId="fe2-teirei-agenda-title" />
            </FormField>
            <FormField label="目安（分）" htmlFor="teirei-agenda-minutes">
              <TextField id="teirei-agenda-minutes" value={minutes} onChange={setMinutes} placeholder="10" testId="fe2-teirei-agenda-minutes" />
            </FormField>
            <FormField label="スライドのページ ID" htmlFor="teirei-agenda-page" help="スライドの URL の #slide=id.○○ の ○○。空でもよい。">
              <TextField id="teirei-agenda-page" value={page} onChange={setPage} placeholder="g123abc_0_0" testId="fe2-teirei-agenda-page" />
            </FormField>
            <Button type="submit" variant="secondary" disabled={!canAdd} testId="fe2-teirei-agenda-add">議題を足す</Button>
          </div>
        </Form>
      )}
    </div>
  );
}
