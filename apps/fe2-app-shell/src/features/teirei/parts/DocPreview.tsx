// 議事録・資料の埋め込み表示。本物は Google の preview / embed を iframe で出す (中身は Drive にだけある・見る人の
// Google ログインと共有に従う)。Google が繋がっていない環境 (demo / mock) の見本ファイル (mock_) はダミーの見た目を出す。
import { Skeleton } from "@dub/ui";
import { teirei } from "@dub/types";
import styles from "../teirei.module.css";

function DummyPreview({ doc }: { doc: teirei.MeetingDoc }): JSX.Element {
  if (doc.kind === "slides") {
    return (
      <div className={styles.dummySlide} data-testid="fe2-teirei-dummy-preview">
        <p className={styles.dummyKicker}>Google スライド (見本)</p>
        <p className={styles.dummyTitle}>{doc.name}</p>
        <p className={styles.dummyNote}>本番ではここに Drive のスライドがそのまま表示されます。</p>
      </div>
    );
  }
  return (
    <div className={styles.dummyDoc} data-testid="fe2-teirei-dummy-preview">
      <p className={styles.dummyKicker}>Google ドキュメント (見本)</p>
      <p className={styles.dummyTitle}>{doc.name}</p>
      {["連絡事項", "決まったこと", "宿題"].map((h) => (
        <div key={h} className={styles.dummyBlock}>
          <p className={styles.dummyHeading}>{h}</p>
          <span className={styles.dummyLine} />
          <span className={styles.dummyLine} data-short />
        </div>
      ))}
      <p className={styles.dummyNote}>本番ではここに Drive のドキュメントがそのまま表示されます。</p>
    </div>
  );
}

export function DocPreview({ doc, pending, pageId }: { doc: teirei.MeetingDoc; pending: boolean; pageId?: string | null }): JSX.Element {
  if (pending) {
    return (
      <div className={styles.frame} data-kind={doc.kind} data-testid="fe2-teirei-preview-skeleton">
        <Skeleton variant="rect" width="100%" height="100%" />
      </div>
    );
  }
  if (doc.fileId.startsWith("mock_")) return <DummyPreview doc={doc} />;
  return (
    <iframe
      className={styles.frame}
      data-kind={doc.kind}
      data-testid="fe2-teirei-embed"
      src={teirei.embedUrl(doc.kind, doc.fileId, pageId)}
      title={`${teirei.DOC_KIND_LABELS[doc.kind]}: ${doc.name}`}
      loading="lazy"
      allow="fullscreen"
      allowFullScreen
    />
  );
}
