// メール設定 > 本人だけが読める受信箱 (T-914). While on, the signed-in user's mail (received,
// sent, and the archive@ copy of their sends) is hidden from every other account — admin /
// maintainer oversight, role sharing, 班・チームの閲覧. Only the user can switch it. Optimistic:
// the switch flips first, a failure restores it and shows a message.
import { useCallback, useEffect, useRef, useState } from "react";
import type { mail } from "@dub/types";
import { SkeletonList, Switch } from "@dub/ui";
import { FormError } from "@dub/app-ui";
import { useMailApi } from "../MailProvider.tsx";
import styles from "./forward.module.css";

export function PrivateMailboxSection({ open }: { open: boolean }): JSX.Element {
  const api = useMailApi();
  const [setting, setSetting] = useState<mail.MailPrivateMailboxSetting | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    const id = ++seq.current;
    setFailed(false);
    api
      .getPrivateMailbox()
      .then((s) => {
        if (id === seq.current) setSetting(s);
      })
      .catch(() => {
        if (id === seq.current) setFailed(true);
      });
  }, [api, open]);

  const toggle = useCallback(
    (enabled: boolean) => {
      const before = setting;
      const id = ++seq.current;
      setError(null);
      setSetting({ enabled, since: before?.since ?? null });
      api
        .setPrivateMailbox(enabled)
        .then((s) => {
          if (id === seq.current) setSetting(s);
        })
        .catch(() => {
          if (id !== seq.current) return;
          setSetting(before);
          setError("切り替えられませんでした。時間をおいてもう一度お試しください。");
        });
    },
    [api, setting],
  );

  return (
    <section className={styles.stack} aria-labelledby="fe2-mail-private-heading" data-testid="fe2-mail-private">
      <h3 id="fe2-mail-private-heading" className={styles.heading}>
        自分だけが読める受信箱
      </h3>
      <p className={styles.lead}>
        オンにすると、あなたのメール（受信・送信）は、管理者や同じロールの人を含め、ほかの誰からも見えなくなります。オフに戻すと元どおりになります。メールは消えません。
      </p>
      <FormError testId="fe2-mail-private-failure">{error}</FormError>
      {setting ? (
        <Switch
          id="fe2-mail-private-enabled"
          checked={setting.enabled}
          onChange={toggle}
          label="自分のメールを自分だけが読めるようにする"
          testId="fe2-mail-private-toggle"
        />
      ) : failed ? (
        <p className={styles.meta} data-testid="fe2-mail-private-error">
          設定を読み込めませんでした。
        </p>
      ) : (
        <SkeletonList rows={1} testId="fe2-mail-private-loading" />
      )}
    </section>
  );
}
