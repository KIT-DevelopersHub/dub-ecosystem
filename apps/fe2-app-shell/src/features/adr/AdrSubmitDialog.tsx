// ADR の「提出」ダイアログ（T-1240 PR2b）。提出時に承認者（統括リーダー）を1人指名する。
// 通信は持たない：承認者の候補（approvers）と提出の処理（onSubmit）は呼ぶ側が渡す（adrApi/adrHooks は別の持ち主）。
// 提出できるのは下書きだけ。decision・reason が空だとサーバーが 422 にするので、先に画面で止める。
import { useRef, useState } from "react";
import { Button, FormField, Modal, Select } from "@dub/ui";
import type { SelectOption } from "@dub/ui";
import { adrLabel, type AdrApprover, type AdrItem } from "./adrTypes.ts";
import styles from "./adrDecide.module.css";

const NONE = "";

/** 提出できる状態か（下書き・決定内容と理由が入っている）。足りないときは理由の文を返す。 */
export function submitBlocker(adr: Pick<AdrItem, "status" | "decision" | "reason">): string | null {
  if (adr.status !== "draft") return "下書きの決定記録だけ提出できます。";
  if (adr.decision.trim() === "") return "決定内容が空です。書いてから提出してください。";
  if (adr.reason.trim() === "") return "理由が空です。書いてから提出してください。";
  return null;
}

export function approverOptions(approvers: readonly AdrApprover[]): SelectOption<string>[] {
  return [
    { value: NONE, label: "選んでください" },
    ...approvers.map((a) => ({ value: a.id, label: a.roleLabel ? `${a.name}（${a.roleLabel}）` : a.name })),
  ];
}

export function AdrSubmitDialog({
  adr,
  approvers,
  approversError = null,
  onSubmit,
  onClose,
}: {
  adr: AdrItem | null;
  approvers: readonly AdrApprover[];
  /** 候補を読めなかった理由（forbidden＝権限なし）。空の候補と区別して画面に出す。 */
  approversError?: "forbidden" | "failed" | null;
  /** 提出の処理。失敗は throw（画面にエラーを出して開いたままにする）。 */
  onSubmit: (input: { adr: AdrItem; approverId: string }) => Promise<void>;
  onClose: () => void;
}): JSX.Element | null {
  if (!adr) return null;
  return <SubmitForm key={adr.id} adr={adr} approvers={approvers} approversError={approversError} onSubmit={onSubmit} onClose={onClose} />;
}

function SubmitForm({ adr, approvers, approversError, onSubmit, onClose }: { adr: AdrItem; approvers: readonly AdrApprover[]; approversError: "forbidden" | "failed" | null; onSubmit: (input: { adr: AdrItem; approverId: string }) => Promise<void>; onClose: () => void }): JSX.Element {
  const [approverId, setApproverId] = useState<string>(adr.approverId ?? NONE);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const blocker = submitBlocker(adr);
  const ready = blocker === null && approverId !== NONE && !pending;

  const submit = async (): Promise<void> => {
    if (!ready || sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onSubmit({ adr, approverId });
      onClose();
    } catch {
      setError("提出できませんでした。もう一度お試しください。");
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  const footer = (
    <>
      <Button variant="ghost" onClick={onClose} disabled={pending} testId="fe2-adr-submit-cancel">キャンセル</Button>
      <Button variant="primary" onClick={() => void submit()} disabled={!ready} loading={pending} testId="fe2-adr-submit-send">提出する</Button>
    </>
  );

  return (
    <Modal open onClose={pending ? () => undefined : onClose} title={`提出: ${adrLabel(adr)} ${adr.title}`} footer={footer} testId="fe2-adr-submit-dialog">
      <div className={styles.form}>
        <p className={styles.note}>提出すると、指名した承認者が確定か差し戻しをします。</p>
        {blocker ? <p className={styles.alert} role="alert" data-testid="fe2-adr-submit-blocker">{blocker}</p> : null}
        <FormField label="承認者（統括リーダー）" htmlFor="adr-approver" required>
          {approversError ? (
            <p className={styles.alert} role="alert" data-testid="fe2-adr-submit-approvers-error">
              {approversError === "forbidden" ? "承認者の候補を読めません（権限なし）。" : "承認者の候補を読み込めませんでした。時間をおいてもう一度お試しください。"}
            </p>
          ) : approvers.length === 0 ? (
            <p className={styles.alert} role="alert" data-testid="fe2-adr-submit-no-approver">承認者の候補がいません。</p>
          ) : (
            <Select<string> id="adr-approver" value={approverId} onChange={setApproverId} options={approverOptions(approvers)} testId="fe2-adr-submit-approver" />
          )}
        </FormField>
        {error ? <p className={styles.alert} role="alert" data-testid="fe2-adr-submit-error">{error}</p> : null}
      </div>
    </Modal>
  );
}
