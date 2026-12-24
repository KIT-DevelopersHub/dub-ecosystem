// SNS投稿の中身。画像のストーリー → 状態を進める → 公開。Cron は使わない（上限いっぱい）ので、
// 画面が GET :id を読むたびに「最後の確認から間隔があいていれば Meta に聞く」形で進める。
import { DubError, errors } from "@dub/errors";
import { sns } from "@dub/types";
import { MetaCallError } from "./meta-client";
import { signMedia, verifyMedia } from "./signing";
import type { AppDeps, PostRow } from "./types";

const toPublic = (r: PostRow): sns.SnsPost => {
  const { r2Key: _k, metaContainerId: _c, lastCheckedAt: _l, ...pub } = r;
  return pub;
};

export class SnsService {
  constructor(private readonly deps: AppDeps) {}

  status(): sns.SnsStatus {
    return { mode: this.deps.meta.mode, configured: this.deps.meta.configured && Boolean(this.deps.signingSecret) && Boolean(this.deps.publicBaseUrl) };
  }

  async list(): Promise<sns.SnsPostList> {
    return { items: (await this.deps.repo.list(50)).map(toPublic) };
  }

  async get(id: string): Promise<sns.SnsPost> {
    const row = await this.load(id);
    return toPublic(await this.advance(row));
  }

  /** 画像のストーリーを1件つくる。コンテナ作成までで返す（公開は get が進める）。 */
  async createImageStory(input: { userId: string; bytes: Uint8Array; contentType: string; name: string }): Promise<sns.SnsPost> {
    const { deps } = this;
    // 鍵が無いときは、ファイルを置く前・Meta を呼ぶ前に止める。
    if (!deps.meta.configured || !deps.signingSecret || !deps.publicBaseUrl) {
      throw new DubError("meta_not_configured", "Meta の連携がまだ設定されていません（鍵なし）", { status: 409 });
    }
    const check = sns.checkImage(input.contentType, input.bytes.byteLength);
    if (!check.ok) throw errors.validationFailed([{ field: "file", reason: check.reason ?? "invalid" }]);
    if (!sns.looksLikeJpeg(input.bytes)) {
      throw errors.validationFailed([{ field: "file", reason: "中身が JPEG ではありません" }]);
    }

    const id = deps.newId();
    const r2Key = `sns/${id}`;
    // 原本は消さずに残す（オーナー決定: 元のデータは残す）。
    await deps.r2.put(r2Key, input.bytes, { httpMetadata: { contentType: sns.IMAGE_MIME } });
    const now = deps.now();
    const row: PostRow = {
      id,
      provider: "instagram",
      kind: "story_image",
      originalName: input.name.slice(0, 200) || "image.jpg",
      r2Key,
      contentType: sns.IMAGE_MIME,
      sizeBytes: input.bytes.byteLength,
      status: "queued",
      metaContainerId: null,
      metaMediaId: null,
      errorCode: null,
      errorMessage: null,
      mode: deps.meta.mode,
      createdBy: input.userId,
      createdAt: now,
      updatedAt: now,
      lastCheckedAt: null,
      publishedAt: null,
    };
    return this.register(row, "image");
  }

  /**
   * 動画のストーリーを1件つくる。本文は R2 へ流しながら置く（95MB を Worker のメモリに載せない）。
   * 長さ（秒）は画面が測って ?seconds= で渡す（Worker では動画を読めない）。中身は先頭の "ftyp" で見る。
   */
  async createVideoStory(input: {
    userId: string;
    body: ReadableStream<Uint8Array>;
    length: number;
    contentType: string;
    seconds: number;
    name: string;
  }): Promise<sns.SnsPost> {
    const { deps } = this;
    if (!deps.meta.configured || !deps.signingSecret || !deps.publicBaseUrl) {
      throw new DubError("meta_not_configured", "Meta の連携がまだ設定されていません（鍵なし）", { status: 409 });
    }
    const check = sns.checkVideo(input.contentType, input.length, input.seconds);
    if (!check.ok) throw errors.validationFailed([{ field: "file", reason: check.reason ?? "invalid" }]);

    // 先頭 12 バイトだけ先に読んで中身を見る。読んだ分は元の流れの前に戻す。
    const reader = input.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    while (got < 12) {
      const r = await reader.read();
      if (r.done) break;
      chunks.push(r.value);
      got += r.value.byteLength;
    }
    const head = new Uint8Array(got);
    let at = 0;
    for (const c of chunks) {
      head.set(c, at);
      at += c.byteLength;
    }
    if (!sns.looksLikeVideo(head)) {
      await reader.cancel().catch(() => undefined);
      throw errors.validationFailed([{ field: "file", reason: "中身が MP4/MOV ではありません" }]);
    }
    let replay = 0;
    const whole = new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        if (replay < chunks.length) return ctrl.enqueue(chunks[replay++]!);
        const r = await reader.read();
        if (r.done) ctrl.close();
        else ctrl.enqueue(r.value);
      },
      cancel: (reason) => reader.cancel(reason),
    });
    // R2 は長さの分かる流れだけ受ける（Workers の FixedLengthStream）。長さが違えば put が失敗する。
    const Fixed = (globalThis as { FixedLengthStream?: new (n: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
    let payload: ReadableStream<Uint8Array> = whole;
    if (Fixed) {
      const fixed = new Fixed(input.length);
      void whole.pipeTo(fixed.writable).catch(() => undefined);
      payload = fixed.readable;
    }

    const contentType = input.contentType.split(";")[0]!.trim().toLowerCase();
    const id = deps.newId();
    const r2Key = `sns/${id}`;
    try {
      // 原本は消さずに残す。
      await deps.r2.put(r2Key, payload as never, { httpMetadata: { contentType } });
    } catch {
      throw errors.validationFailed([{ field: "file", reason: "動画を受け取れませんでした（大きさが合いません）" }]);
    }
    const now = deps.now();
    const row: PostRow = {
      id,
      provider: "instagram",
      kind: "story_video",
      originalName: input.name.slice(0, 200) || "video.mp4",
      r2Key,
      contentType,
      sizeBytes: input.length,
      status: "queued",
      metaContainerId: null,
      metaMediaId: null,
      errorCode: null,
      errorMessage: null,
      mode: deps.meta.mode,
      createdBy: input.userId,
      createdAt: now,
      updatedAt: now,
      lastCheckedAt: null,
      publishedAt: null,
    };
    return this.register(row, "video");
  }

  /** 記録して、署名つき URL で Meta にコンテナを作らせる（画像・動画で同じ）。 */
  private async register(row: PostRow, kind: "image" | "video"): Promise<sns.SnsPost> {
    const { deps } = this;
    await deps.repo.insert(row);
    try {
      const exp = Math.floor(Date.parse(row.createdAt) / 1000) + sns.MEDIA_URL_TTL_SECONDS;
      const sig = await signMedia(deps.signingSecret!, row.id, exp);
      const mediaUrl = `${deps.publicBaseUrl}${sns.MEDIA_PUBLIC_PATH}/${row.id}?exp=${exp}&sig=${sig}`;
      const { containerId } = await deps.meta.createStoryContainer({ kind, mediaUrl, postId: row.id });
      await deps.repo.update(row.id, { status: "container_created", metaContainerId: containerId, updatedAt: deps.now() });
    } catch (e) {
      await this.fail(row.id, e);
    }
    return toPublic(await this.load(row.id));
  }

  /** Meta が画像を取りに来る道。署名・期限・状態を見て R2 の中身を返す。違えば 404（理由は漏らさない）。 */
  async readMedia(id: string, exp: number, sig: string): Promise<{ body: ReadableStream | ArrayBuffer; contentType: string } | null> {
    const { deps } = this;
    if (!deps.signingSecret || !sns.POST_ID_PATTERN.test(id)) return null;
    const verdict = await verifyMedia(deps.signingSecret, id, exp, sig, Math.floor(Date.parse(deps.now()) / 1000));
    if (verdict !== "ok") return null;
    const row = await deps.repo.get(id);
    if (!row || row.status === "published" || row.status === "failed") return null;
    const obj = await deps.r2.get(row.r2Key);
    if (!obj) return null;
    return { body: obj.body as unknown as ReadableStream, contentType: row.contentType };
  }

  private async load(id: string): Promise<PostRow> {
    const row = await this.deps.repo.get(id);
    if (!row) throw errors.notFound("sns post");
    return row;
  }

  private async fail(id: string, e: unknown): Promise<void> {
    const code = e instanceof MetaCallError ? e.code : "sns_internal_error";
    const message = e instanceof MetaCallError ? e.message : "送信中にエラーが起きました";
    await this.deps.repo.update(id, { status: "failed", errorCode: code, errorMessage: message.slice(0, 500), updatedAt: this.deps.now() });
  }

  /** 読んだときに状態を1歩進める。終わった投稿はそのまま返す。 */
  private async advance(row: PostRow): Promise<PostRow> {
    const { deps } = this;
    if (row.status !== "container_created" || !row.metaContainerId) return row;
    const nowMs = Date.parse(deps.now());
    if (nowMs - Date.parse(row.createdAt) > deps.giveUpAfterMs) {
      await deps.repo.update(row.id, { status: "failed", errorCode: "timeout", errorMessage: "Meta の処理が終わりませんでした（5分）", updatedAt: deps.now() });
      return this.load(row.id);
    }
    if (row.lastCheckedAt && nowMs - Date.parse(row.lastCheckedAt) < deps.statusIntervalMs) return row;
    try {
      await deps.repo.update(row.id, { lastCheckedAt: deps.now() });
      const { state, detail } = await deps.meta.getContainerState(row.metaContainerId);
      if (state === "ERROR" || state === "EXPIRED") {
        throw new MetaCallError(`meta_${state.toLowerCase()}`, detail ?? `Meta が ${state} を返しました`);
      }
      if (state === "FINISHED") {
        // 変えられたほうだけが publish する（同時に読まれても二重に出さない）。
        if (!(await deps.repo.claim(row.id, "container_created", "publishing", deps.now()))) return this.load(row.id);
        try {
          const { mediaId } = await deps.meta.publish(row.metaContainerId, row.id);
          await deps.repo.update(row.id, { status: "published", metaMediaId: mediaId, publishedAt: deps.now(), updatedAt: deps.now() });
        } catch (e) {
          await this.fail(row.id, e);
        }
      }
    } catch (e) {
      await this.fail(row.id, e);
    }
    return this.load(row.id);
  }
}
