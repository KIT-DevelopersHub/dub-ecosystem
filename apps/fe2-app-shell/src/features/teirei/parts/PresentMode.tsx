// 発表モード: 回の中身をスライドのように 1 ページずつ全画面で出す (表紙 → アジェンダ → セクション → 前回の宿題 → まとめ)。
// ページ割りは @dub/types teirei.presentationSlides。← → / Space / PageUp・PageDown で送る。Esc で閉じる (Modal が持つ)。
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Modal } from "@dub/ui";
import { teirei } from "@dub/types";
import styles from "./present.module.css";

function Slide({ slide }: { slide: teirei.PresentationSlide }): JSX.Element {
  switch (slide.kind) {
    case "cover":
      return (
        <div className={styles.cover}>
          <h2 className={styles.coverTitle}>{slide.title}</h2>
          <p className={styles.coverSub}>{slide.subtitle}</p>
        </div>
      );
    case "agenda":
      return (
        <div className={styles.body}>
          <h2 className={styles.title}>{slide.title}</h2>
          <ol className={styles.agenda}>
            {slide.items.map((t, i) => (
              <li key={i}>
                <span className={styles.num}>{String(i + 1).padStart(2, "0")}</span>
                {t || "（無題）"}
              </li>
            ))}
          </ol>
        </div>
      );
    case "section":
      return (
        <div className={styles.body}>
          <h2 className={styles.title}>{slide.title || "（無題）"}</h2>
          {slide.presenter && <p className={styles.presenter}>{slide.presenter}</p>}
          {slide.items.length === 0 ? (
            <p className={styles.empty}>（項目なし）</p>
          ) : (
            <ol className={styles.points}>
              {slide.items.map((it) => (
                <li key={it.id}>
                  <span>{it.text}</span>
                  {it.note && <span className={styles.answer}>→ {it.note}</span>}
                </li>
              ))}
            </ol>
          )}
        </div>
      );
    case "homeworkCheck":
      return (
        <div className={styles.body}>
          <h2 className={styles.title}>{slide.title}</h2>
          <ul className={styles.points}>
            {slide.items.map((h) => (
              <li key={h.id} data-done={h.done || undefined}>
                <span>
                  {h.done ? "済 " : "□ "}
                  {h.text}
                </span>
                <span className={styles.meta}>
                  {[h.assignee, h.due ? `期限 ${h.due}` : "", h.fromNumber ? `第${h.fromNumber}回から` : ""].filter(Boolean).join(" ・ ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      );
    case "wrapup":
      return (
        <div className={styles.body}>
          <h2 className={styles.title}>{slide.title}</h2>
          {slide.decisions.length > 0 && (
            <>
              <h3 className={styles.sub}>決まったこと</h3>
              <ul className={styles.points}>{slide.decisions.map((d) => <li key={d.id}>{d.text}</li>)}</ul>
            </>
          )}
          {slide.homework.length > 0 && (
            <>
              <h3 className={styles.sub}>宿題</h3>
              <ul className={styles.points}>
                {slide.homework.map((h) => (
                  <li key={h.id}>
                    <span>{h.text}</span>
                    <span className={styles.meta}>{[h.assignee, h.due ? `期限 ${h.due}` : ""].filter(Boolean).join(" ・ ")}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      );
  }
}

export function PresentMode({ meeting, session, onClose }: {
  meeting: teirei.Meeting;
  session: Pick<teirei.MeetingSession, "number" | "date" | "content">;
  onClose: () => void;
}): JSX.Element {
  const slides = useMemo(() => teirei.presentationSlides(meeting, session), [meeting, session]);
  const [page, setPage] = useState(0);
  const last = slides.length - 1;
  const go = (d: number) => setPage((p) => Math.min(last, Math.max(0, p + d)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        setPage((p) => Math.min(last, p + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        setPage((p) => Math.max(0, p - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last]);

  const current = slides[Math.min(page, last)]!;
  return (
    <Modal
      open
      size="full"
      onClose={onClose}
      title={`第${session.number}回 ${meeting.title}`}
      testId="fe2-teirei-present"
      footer={
        <div className={styles.footer}>
          <Badge tone="neutral" testId="fe2-teirei-present-page">{page + 1} / {slides.length}</Badge>
          <div className={styles.nav}>
            <Button variant="secondary" onClick={() => go(-1)} disabled={page === 0} testId="fe2-teirei-present-prev">前へ</Button>
            <Button onClick={() => go(1)} disabled={page >= last} testId="fe2-teirei-present-next">次へ</Button>
          </div>
        </div>
      }
    >
      <div className={styles.stage} data-kind={current.kind} data-testid="fe2-teirei-present-slide">
        <Slide slide={current} />
      </div>
    </Modal>
  );
}
