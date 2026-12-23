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
    await deps.repo.insert(row);

    try {
      const exp = Math.floor(Date.parse(now) / 1000) + sns.MEDIA_URL_TTL_SECONDS;
      const sig = await signMedia(deps.signingSecret, id, exp);
      const mediaUrl = `${deps.publicBaseUrl}${sns.MEDIA_PUBLIC_PATH}/${id}?exp=${exp}&sig=${sig}`;
      const { containerId } = await deps.meta.createStoryContainer({ kind: "image", mediaUrl, postId: id });
      await deps.repo.update(id, { status: "container_created", metaContainerId: containerId, updatedAt: deps.now() });
    } catch (e) {
      await this.fail(id, e);
    }
    return toPublic(await this.load(id));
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
