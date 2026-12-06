// 1 回 × 1 種類 (議事録 or 資料) のパネル。紐付いていれば埋め込み + 「Google で開く」、無ければ作り方を選ぶ
// (前の回からコピー / テンプレートから / 空のファイル) か、既にある Drive の URL を貼って紐付ける。
import { useState } from "react";
import { Button, ConfirmDialog, Form, FormField, TextField } from "@dub/ui";
import { teirei } from "@dub/types";
import { isTempDoc, useCreateDoc, useLinkDoc, useUnlinkDoc } from "../teireiHooks.ts";
import { DocPreview } from "./DocPreview.tsx";
import styles from "../teirei.module.css";

const ORIGIN_TEXT: Record<teirei.DocOrigin, string> = { previous: "前の回からコピー", template: "テンプレートから作成", blank: "空のファイルから作成", linked: "既存のファイルを紐付け" };

export function DocPanel({ meeting, occurrence, kind, canEdit }: {
  meeting: teirei.TeireiMeeting;
  occurrence: teirei.TeireiOccurrence;
  kind: teirei.DocKind;
  canEdit: boolean;
}): JSX.Element {
  const doc = occurrence[kind];
  const label = teirei.DOC_KIND_LABELS[kind];
  const create = useCreateDoc(meeting.title);
  const link = useLinkDoc();
  const unlink = useUnlinkDoc();
  const [url, setUrl] = useState("");
  const [confirming, setConfirming] = useState(false);
  const key = { meetingId: meeting.id, date: occurrence.date, kind };

  if (doc) {
    const pending = isTempDoc(doc);
    return (
      <div className={styles.panel} data-testid={`fe2-teirei-doc-${kind}`}>
        <div className={styles.docBar}>
          <div className={styles.docInfo}>
            <p className={styles.docName}>{doc.name}</p>
            <p className={styles.note}>{pending ? "Drive に用意しています…" : ORIGIN_TEXT[doc.origin]}</p>
          </div>
          <div className={styles.docActions}>
            {!pending && (
              <a className={styles.openLink} href={teirei.openUrl(kind, doc.fileId)} target="_blank" rel="noreferrer" data-testid={`fe2-teirei-open-${kind}`}>
                Google で開く（編集）
              </a>
            )}
            <Button variant="ghost" size="sm" disabled={!canEdit || pending} onClick={() => setConfirming(true)} testId={`fe2-teirei-unlink-${kind}`}>
              紐付けを外す
            </Button>
          </div>
        </div>
        <DocPreview doc={doc} pending={pending} />
        <ConfirmDialog
          open={confirming}
          title={`${label}の紐付けを外しますか`}
          message="Dub からの紐付けだけを外します。Drive のファイルは消えません。"
          confirmLabel="外す"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            unlink.mutate(key);
            setConfirming(false);
          }}
        />
      </div>
    );
  }

  const prev = teirei.previousDoc(meeting.occurrences, occurrence.date, kind);
  const templateId = kind === "minutes" ? meeting.settings.minutesTemplateId : meeting.settings.slidesTemplateId;
  const run = (from: teirei.DocSource) => create.mutate({ ...key, from });
  const urlOk = teirei.parseDriveFileId(url) !== null;

  return (
    <div className={styles.panel} data-testid={`fe2-teirei-empty-${kind}`}>
      <div className={styles.emptyCard}>
        <p className={styles.emptyTitle}>この回の{label}はまだありません</p>
        <p className={styles.note}>
          Drive に{kind === "minutes" ? " Google ドキュメント" : " Google スライド"}を作って紐付けます。中身は Drive にあり、Dub では埋め込みで表示します。
        </p>
        <div className={styles.createRow}>
          <Button onClick={() => run("previous")} disabled={!canEdit || !prev} testId={`fe2-teirei-create-previous-${kind}`}>
            {prev ? `前の回（${teirei.formatDate(prev.date)}）からコピー` : "前の回からコピー"}
          </Button>
          <Button variant="secondary" onClick={() => run("template")} disabled={!canEdit || !templateId} testId={`fe2-teirei-create-template-${kind}`}>
            テンプレートから作成
          </Button>
          <Button variant="ghost" onClick={() => run("blank")} disabled={!canEdit} testId={`fe2-teirei-create-blank-${kind}`}>
            空のファイルを作成
          </Button>
        </div>
        {!templateId && <p className={styles.note}>テンプレートは右上の「設定」で Drive の URL を入れると使えます。</p>}
        <Form
          onSubmit={() => {
            if (!urlOk) return;
            link.mutate({ ...key, url });
            setUrl("");
          }}
        >
          <FormField label={`既にある${label}を紐付ける`} htmlFor={`teirei-link-${kind}`} help="Drive / ドキュメント / スライドの URL。共有の設定は変えません。">
            <div className={styles.linkRow}>
              <TextField id={`teirei-link-${kind}`} value={url} onChange={setUrl} placeholder="https://docs.google.com/..." disabled={!canEdit} testId={`fe2-teirei-link-url-${kind}`} />
              <Button type="submit" variant="secondary" disabled={!canEdit || !urlOk} testId={`fe2-teirei-link-${kind}`}>紐付け</Button>
            </div>
          </FormField>
        </Form>
      </div>
    </div>
  );
}
