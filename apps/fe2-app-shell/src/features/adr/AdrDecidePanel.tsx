// ADR の「確定・差し戻し」パネル（T-1240 PR2b）。提出済みの決定記録に出す。
// 押せるのは指名された承認者本人か identity:admin（event:admin の関門は API 側）。差し戻しは理由が必須。
// 通信は持たない：確定（onApprove）と差し戻し（onReturn）は呼ぶ側が渡す。
import { useRef, useState } from "react";
import { Button, FormField, Textarea } from "@dub/ui";
import type { AdrItem } from "./adrTypes.ts";
import styles from "./adrDecide.module.css";

/** 確定・差し戻しを出してよいか：提出済み、かつ（指名された承認者本人 か identity:admin）。 */
export function canDecideAdr(adr: Pick<AdrItem, "status" | "approverId">, user: { id: string; isIdentityAdmin: boolean }): boolean {
  return adr.status === "submitted" && (adr.approverId === user.id || user.isIdentityAdmin);
}

export function AdrDecidePanel({
  adr,
  user,
  onApprove,
  onReturn,
}: {
  adr: AdrItem;
  user: { id: string; isIdentityAdmin: boolean };
  /** 確定の処理。失敗は throw。 */
  onApprove: (adr: AdrItem) => Promise<void>;
  /** 差し戻しの処理（理由つき）。失敗は throw。 */
  onReturn: (input: { adr: AdrItem; reason: string }) => Promise<void>;
}): JSX.Element | null {
  const [mode, setMode] = useState<"idle" | "return">("idle");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  if (!canDecideAdr(adr, user)) return null;

  const run = async (job: () => Promise<void>, failed: string): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await job();
      setMode("idle");
      setReason("");
    } catch {
      setError(failed);
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  return (
    <div className={styles.panel} data-testid="fe2-adr-decide-panel">
      <p className={styles.note}>この決定記録の承認者として、確定するか差し戻します。</p>
      {mode === "return" ? (
        <FormField label="差し戻しの理由" htmlFor="adr-return-reason" required help="作成した人に届きます。">
          <Textarea id="adr-return-reason" testId="fe2-adr-return-reason" rows={3} value={reason} onChange={setReason} />
        </FormField>
      ) : null}
      {error ? <p className={styles.alert} role="alert" data-testid="fe2-adr-decide-error">{error}</p> : null}
      <div className={styles.actions}>
        {mode === "idle" ? (
          <>
            <Button variant="primary" disabled={pending} loading={pending} onClick={() => void run(() => onApprove(adr), "確定できませんでした。もう一度お試しください。")} testId="fe2-adr-approve">確定する</Button>
            <Button variant="ghost" disabled={pending} onClick={() => setMode("return")} testId="fe2-adr-return-open">差し戻す</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={pending} onClick={() => { setMode("idle"); setError(null); }} testId="fe2-adr-return-cancel">やめる</Button>
            <Button variant="danger" disabled={pending || reason.trim() === ""} loading={pending} onClick={() => void run(() => onReturn({ adr, reason: reason.trim() }), "差し戻せませんでした。もう一度お試しください。")} testId="fe2-adr-return-send">差し戻す</Button>
          </>
        )}
      </div>
    </div>
  );
}
