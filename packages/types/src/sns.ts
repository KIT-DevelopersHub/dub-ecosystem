// SNS投稿アプリ (sns-service /sns/instagram/stories)。インスタのストーリーを Dub から出す。
// 条件（JPEG のみ・8MB 以下など）は Meta の公式条件。サーバと画面が同じ関数を使う（画面で先に弾く）。
// Meta の鍵は sns-service の secret にだけ置く。ここにも画面にも出さない。
import type { ISODateTime, UserId } from "./common";

export const STORIES_PATH = "/sns/instagram/stories";
export const STATUS_PATH = "/sns/instagram/status";

/** 画像：JPEG だけ・8MB 以下（PNG は画面で JPEG に変えてから送る）。 */
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const IMAGE_MIME = "image/jpeg";
/** 動画（あとの段階で対応）：MP4/MOV・3〜60秒・95MB 以下。Meta は 100MB だが、Cloudflare の本文上限（Free/Pro は 100 MB。単位は公式に書かれていない）の手前で止めるため 95,000,000 バイト。 */
export const VIDEO_MAX_BYTES = 95_000_000;
export const VIDEO_MIN_SECONDS = 3;
export const VIDEO_MAX_SECONDS = 60;
export const VIDEO_MIMES: readonly string[] = ["video/mp4", "video/quicktime"];

export type SnsPostKind = "story_image" | "story_video";
/** queued → container_created → publishing → published ／ failed */
export type SnsPostStatus = "queued" | "container_created" | "publishing" | "published" | "failed";
/** live = 本物の Meta へ送る・mock = Meta を呼ばない（staging）。 */
export type SnsMode = "live" | "mock";

export interface SnsPost {
  id: string;
  provider: "instagram";
  kind: SnsPostKind;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  status: SnsPostStatus;
  mode: SnsMode;
  metaMediaId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdBy: UserId;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  publishedAt: ISODateTime | null;
}

export interface SnsStatus {
  mode: SnsMode;
  /** Meta の鍵が入っているか（鍵そのものは返さない）。false なら送るボタンは無効。 */
  configured: boolean;
}

export interface SnsPostList {
  items: SnsPost[];
}

export const TERMINAL_STATUSES: readonly SnsPostStatus[] = ["published", "failed"];
export const STATUS_LABELS: Readonly<Record<SnsPostStatus, string>> = {
  queued: "準備中",
  container_created: "Meta が受け取りました（確認中）",
  publishing: "公開中",
  published: "送りました",
  failed: "失敗",
};

export interface MediaCheck {
  ok: boolean;
  /** 画面にそのまま出せる理由（ok のときは null）。 */
  reason: string | null;
}

/** 画像の条件（種類と大きさ）。サーバと画面で同じ。 */
export function checkImage(contentType: string, sizeBytes: number): MediaCheck {
  if (contentType.split(";")[0]!.trim().toLowerCase() !== IMAGE_MIME) {
    return { ok: false, reason: "画像は JPEG だけ送れます（PNG は変換してから送ります）" };
  }
  if (!(sizeBytes > 0)) return { ok: false, reason: "ファイルが空です" };
  if (sizeBytes > IMAGE_MAX_BYTES) return { ok: false, reason: "画像は 8MB 以下にしてください" };
  return { ok: true, reason: null };
}

/** JPEG の先頭 3 バイト (FF D8 FF)。名前や type を偽っても中身で見る。 */
export function looksLikeJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** MP4/MOV の先頭（4〜8 バイト目が "ftyp"）。名前や type を偽っても中身で見る。 */
export function looksLikeVideo(head: Uint8Array): boolean {
  return head.length >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70;
}

/** 動画の条件（画面とサーバが同じ関数を使う）。 */
export function checkVideo(contentType: string, sizeBytes: number, seconds: number): MediaCheck {
  if (!VIDEO_MIMES.includes(contentType.split(";")[0]!.trim().toLowerCase())) {
    return { ok: false, reason: "動画は MP4 か MOV だけ送れます" };
  }
  if (!(sizeBytes > 0)) return { ok: false, reason: "ファイルが空です" };
  if (sizeBytes > VIDEO_MAX_BYTES) return { ok: false, reason: "動画は 95MB 以下にしてください" };
  if (seconds < VIDEO_MIN_SECONDS || seconds > VIDEO_MAX_SECONDS) {
    return { ok: false, reason: `動画は ${VIDEO_MIN_SECONDS}〜${VIDEO_MAX_SECONDS} 秒にしてください` };
  }
  return { ok: true, reason: null };
}

/** 署名つき URL の有効時間（Meta が取りに来る 1 回分）。 */
export const MEDIA_URL_TTL_SECONDS = 60 * 60;
export const MEDIA_PUBLIC_PATH = "/api/v1/public/sns-media";
export const POST_ID_PATTERN = /^snp_[A-Za-z0-9]{6,40}$/;
