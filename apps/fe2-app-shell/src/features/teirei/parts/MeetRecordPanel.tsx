// 議事録への道: その回のカレンダー側の議事録 (Meet の文字起こし・Gemini のメモ)。会議のあとに Dub が自動で取り込む。
// 本文は Dub の中にだけあり (Drive では共有しない)、読めるのは招待された人・定例を作った人・ミーティング編集の権限者だけ。
// ここに出るのは選んだ回の分だけ。Drive の議事録 (上のタブ) とは別物で、並べて見られるようにする。
import { Badge, Button, SkeletonList } from "@dub/ui";
import { teirei } from "@dub/types";
import { ApiError } from "../../../lib/api-client.tsx";
import { useCalendarMinutes } from "../teireiHooks.ts";
import styles from "../teirei.module.css";

export function MeetRecordPanel({ meeting, occurrence }: { meeting: teirei.TeireiMeeting; occurrence: teirei.TeireiOccurrence }): JSX.Element {
  const q = useCalendarMinutes(meeting.id);
  const tid = "fe2-teirei-meetrecord";
  const items = (q.data?.items ?? []).filter((i) => i.date === occurrence.date);

  return (
    <section className={styles.panel} aria-label="Meet の記録" data-testid={tid}>
      <h3 className={styles.sectionTitle}>Meet の記録（自動）</h3>
      {q.isPending ? (
        <SkeletonList rows={2} testId={`${tid}-loading`} />
      ) : q.isError ? (
        ApiError.isApiError(q.error) && q.error.status === 403 ? (
          <p className={styles.note} data-testid={`${tid}-forbidden`}>
            Meet の記録は、招待された人・この定例を作った人・ミーティング編集の権限がある人だけが見られます。
          </p>
        ) : (
          <p className={styles.warning} role="status" data-testid={`${tid}-error`}>
            Meet の記録を読み込めませんでした。<Button variant="ghost" size="sm" onClick={() => void q.refetch()}>再読み込み</Button>
          </p>
        )
      ) : items.length === 0 ? (
        <p className={styles.note} data-testid={`${tid}-empty`}>
          この回の記録はまだありません。会議が終わると、Meet の文字起こしと Gemini のメモが自動で入ります。
        </p>
      ) : (
        items.map((it) => (
          <div key={it.conferenceRecord} className={styles.recordItem} data-testid={`${tid}-item`}>
            {it.pending && (
              <Badge tone="neutral" testId={`${tid}-pending`}>
                取り込み中
              </Badge>
            )}
            {it.notes && (
              <div data-testid={`${tid}-notes`}>
                <p className={styles.note}>メモ（Gemini）</p>
                <p className={styles.recordBody}>{it.notes}</p>
              </div>
            )}
            {it.transcript && (
              <details data-testid={`${tid}-transcript`}>
                <summary className={styles.note}>文字起こしの全文</summary>
                <p className={styles.recordBody}>{it.transcript}</p>
              </details>
            )}
          </div>
        ))
      )}
    </section>
  );
}
