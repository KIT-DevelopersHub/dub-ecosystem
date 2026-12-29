// イベント詳細に出す「確定した決定記録」。確定（decided）だけを新しい順に最大 5 件。全件は /events/:id/adrs。
import { Button } from "@dub/ui";
import { useAdrs } from "./adrHooks.ts";
import { adrLabel } from "./adrTypes.ts";
import styles from "./adrDecided.module.css";

export const DECIDED_PANEL_MAX = 5;

export function AdrDecidedPanel({ eventId, onOpenAll }: { eventId: string; onOpenAll: () => void }): JSX.Element | null {
  const list = useAdrs(eventId, "decided");
  // 読み込み中・失敗のときは何も出さない（イベント詳細の本体を邪魔しない）。
  if (list.isPending || list.isError) return null;
  const items = [...list.data.items]
    .sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""))
    .slice(0, DECIDED_PANEL_MAX);
  return (
    <section className={styles.section} data-testid="fe2-adr-decided">
      <h2 className={styles.heading}>確定した決定記録</h2>
      {items.length === 0 ? (
        <p className={styles.empty} data-testid="fe2-adr-decided-empty">まだ確定した決定記録はありません。</p>
      ) : (
        <ul className={styles.list}>
          {items.map((a) => (
            <li key={a.id} className={styles.item} data-testid={`fe2-adr-decided-${a.id}`}>
              <div className={styles.itemHead}>
                <span className={styles.no}>{adrLabel(a)}</span>
                <span className={styles.date}>{(a.decidedAt ?? "").slice(0, 10)}</span>
              </div>
              <p className={styles.title}>{a.title}</p>
              {a.decision && <p className={styles.decision}>{a.decision}</p>}
            </li>
          ))}
        </ul>
      )}
      <Button variant="ghost" size="sm" onClick={onOpenAll} testId="fe2-adr-decided-open-all">決定記録をすべて見る</Button>
    </section>
  );
}
