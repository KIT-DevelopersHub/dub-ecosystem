// SNS投稿：インスタのストーリーを Dub から出す。
//  - 権限：app:sns:view で開ける。送れるのは app:sns:edit + sns:post の人だけ（外に出るため）。
//  - 送る前に画面で止める：JPEG だけ・8MB 以下（PNG はここで JPEG に変える）。動画は MP4/MOV・3〜60 秒・95MB 以下。
//  - Meta の鍵が無いとき（鍵なし）は上に出して、送るボタンを使えなくする。mock のときは「テスト」と出す。
//  - 送る前に必ず確認（間違って公開しないため）。送ったあとは、公開か失敗まで自動で進みを見せる。
import { useEffect, useRef, useState } from "react";
import { Badge, Button, EmptyState, ErrorState, PageHeader, SkeletonList, Stack } from "@dub/ui";
import { sns } from "@dub/types";
import { useAppCapability, usePermissions } from "../../auth/AuthProvider.tsx";
import { isPending, useSendStory, useSnsPosts, useSnsStatus } from "./snsHooks.ts";
import { prepareMedia, type PreparedImage } from "./snsImage.ts";
import styles from "./sns.module.css";

const fmt = (iso: string): string =>
  new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().replace("T", " ").slice(5, 16).replace("-", "/");

const TONE: Record<sns.SnsPostStatus, "info" | "success" | "danger" | "neutral"> = {
  queued: "neutral",
  container_created: "info",
  publishing: "info",
  published: "success",
  failed: "danger",
};

function Composer({ canSend, blockedReason }: { canSend: boolean; blockedReason: string | null }): JSX.Element {
  const [image, setImage] = useState<PreparedImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const send = useSendStory();

  useEffect(() => {
    if (!image) return setPreviewUrl(null);
    const url = typeof URL.createObjectURL === "function" ? URL.createObjectURL(image.blob) : null;
    setPreviewUrl(url);
    return () => {
      if (url && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
    };
  }, [image]);

  const onPick = async (file: File | undefined): Promise<void> => {
    setImage(null);
    setError(null);
    setConfirming(false);
    if (!file) return;
    const r = await prepareMedia(file);
    if (r.ok) setImage(r.image);
    else setError(r.reason);
  };

  const reset = (): void => {
    setImage(null);
    setConfirming(false);
    if (input.current) input.current.value = "";
  };

  return (
    <section className={styles.composer} aria-label="ストーリーを作る" data-testid="fe2-sns-composer">
      <div className={styles.pick}>
        <label htmlFor="sns-file" className={styles.label}>画像か動画を選ぶ（JPEG・PNG・MP4・MOV）</label>
        <input
          id="sns-file"
          ref={input}
          type="file"
          accept="image/jpeg,image/png,video/mp4,video/quicktime"
          data-testid="fe2-sns-file"
          disabled={!canSend}
          onChange={(e) => void onPick(e.target.files?.[0])}
        />
        <ul className={styles.rules}>
          <li>JPEG は 8MB 以下（PNG は JPEG に変えて送ります）</li>
          <li>動画は MP4 か MOV・3〜60 秒・95MB 以下</li>
          <li>9:16（縦長）がおすすめです</li>
          <li>リンク・アンケート・場所のスタンプは付けられません</li>
          <li>ストーリーは 24 時間で消えます</li>
        </ul>
        {error && <p className={styles.error} role="alert" data-testid="fe2-sns-file-error">{error}</p>}
      </div>

      <div className={styles.previewCol}>
        <div className={styles.preview} data-testid="fe2-sns-preview" aria-label="9:16 のプレビュー">
          {previewUrl && image?.seconds !== undefined ? (
            <video src={previewUrl} controls muted playsInline className={styles.previewImg} aria-label="送る動画のプレビュー" data-testid="fe2-sns-preview-video" />
          ) : previewUrl ? (
            <img src={previewUrl} alt="送る画像のプレビュー" className={styles.previewImg} />
          ) : (
            <span className={styles.previewEmpty}>プレビュー</span>
          )}
        </div>
        {image?.notes.map((n) => (
          <p key={n} className={styles.note} data-testid="fe2-sns-note">{n}</p>
        ))}
        {blockedReason && <p className={styles.warning} role="status" data-testid="fe2-sns-blocked">{blockedReason}</p>}
        {!confirming ? (
          <Button testId="fe2-sns-send" disabled={!canSend || !image || send.isPending} onClick={() => setConfirming(true)}>
            ストーリーを送る
          </Button>
        ) : (
          <div className={styles.confirm} role="alertdialog" aria-label="送る前の確認" data-testid="fe2-sns-confirm">
            <p>インスタに公開されます。送りますか？</p>
            <Stack gap={2}>
              <Button
                testId="fe2-sns-confirm-send"
                disabled={send.isPending}
                onClick={() => {
                  if (!image) return;
                  send.mutate({ blob: image.blob, name: image.name, seconds: image.seconds },{ onSuccess: reset, onSettled: () => setConfirming(false) });
                }}
              >
                送る
              </Button>
              <Button variant="secondary" testId="fe2-sns-confirm-cancel" onClick={() => setConfirming(false)}>やめる</Button>
            </Stack>
          </div>
        )}
      </div>
    </section>
  );
}

function History(): JSX.Element {
  const posts = useSnsPosts();
  if (posts.isPending) return <SkeletonList rows={3} />;
  if (posts.isError) {
    return <ErrorState testId="fe2-sns-error" error={{ code: "INTERNAL", message: "記録を読み込めませんでした。" }} onRetry={() => void posts.refetch()} />;
  }
  if (posts.data.items.length === 0) {
    return <EmptyState testId="fe2-sns-empty" icon="megaphone" title="まだ送っていません" description="送ると、いつ・だれが・結果がここに残ります。" />;
  }
  return (
    <table className={styles.table} data-testid="fe2-sns-history">
      <thead>
        <tr><th>いつ</th><th>だれが</th><th>ファイル</th><th>結果</th></tr>
      </thead>
      <tbody>
        {posts.data.items.map((p) => (
          <tr key={p.id} data-testid={`fe2-sns-post-${p.id}`}>
            <td>{fmt(p.createdAt)}</td>
            <td>{p.createdBy}</td>
            <td>{p.originalName}</td>
            <td>
              <Badge tone={TONE[p.status]}>{sns.STATUS_LABELS[p.status]}</Badge>
              {p.mode === "mock" && <Badge tone="neutral">テスト（Meta には送っていません）</Badge>}
              {p.status === "failed" && p.errorMessage && <span className={styles.failReason}>{p.errorMessage}</span>}
              {isPending(p) && <span className={styles.note}> 進み具合を確認しています…</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function SnsScreen(): JSX.Element {
  const { canEdit } = useAppCapability("sns");
  const { can } = usePermissions();
  const status = useSnsStatus();
  const mayPost = canEdit && can("sns:post");

  let blocked: string | null = null;
  if (!mayPost) blocked = "送るには「SNS投稿」の編集と sns:post の権限が必要です。ロール管理で付けてもらってください。";
  else if (status.data && !status.data.configured) blocked = "Meta の連携がまだ設定されていません（鍵なし）。設定が済むまで送れません。";

  return (
    <div className={styles.page}>
      <Stack gap={6} testId="fe2-sns-screen">
        <PageHeader
          testId="fe2-sns-header"
          title="SNS投稿（インスタのストーリー）"
          description="画像か動画を選んで、インスタのストーリーに送ります。送った記録は下に残ります。"
        />
        {status.data?.mode === "mock" && (
          <p className={styles.note} role="status" data-testid="fe2-sns-mock">テスト用です。Meta には何も送りません（記録だけ残ります）。</p>
        )}
        <Composer canSend={mayPost && status.data?.configured === true} blockedReason={blocked} />
        <h2 className={styles.h2}>送った記録</h2>
        <History />
      </Stack>
    </div>
  );
}
