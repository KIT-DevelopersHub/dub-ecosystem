// 送る前に画面で先に弾く（Meta の公式条件は @dub/types sns が SoT）。
//  - 画像：JPEG と PNG を選べる。PNG はここ（ブラウザの canvas）で JPEG に変えてから送る（サーバーでは変換しない）。
//  - 変換後も 8MB を超えるなら弾く。9:16 でなければ注意を出す（弾かない）。
//  - 動画：MP4/MOV・3〜60 秒・95MB 以下。長さはここ（video 要素）で測って、サーバへ ?seconds= で渡す。
import { sns } from "@dub/types";

export interface PreparedImage {
  blob: Blob;
  /** 送るときのファイル名（PNG は .jpg にする）。 */
  name: string;
  /** 画面に出す注意（弾かない）。 */
  notes: string[];
  width: number;
  height: number;
  converted: boolean;
  /** 動画のときだけ入る長さ（秒）。入っていれば動画として送る。 */
  seconds?: number;
}

export type PrepareResult = { ok: true; image: PreparedImage } | { ok: false; reason: string };

const RATIO = 9 / 16;

/** 種類だけ見て、画面に出す理由を返す（中身は読まない）。 */
export function checkSelected(file: { type: string; size: number }): string | null {
  const type = file.type.toLowerCase();
  if (type.startsWith("video/")) {
    if (!sns.VIDEO_MIMES.includes(type)) return "動画は MP4 か MOV だけ送れます";
    if (!(file.size > 0)) return "ファイルが空です";
    return file.size > sns.VIDEO_MAX_BYTES ? "動画は 95MB 以下にしてください" : null; // 長さは読み込んでから見る
  }
  if (type === sns.IMAGE_MIME) return sns.checkImage(type, file.size).reason;
  if (type === "image/png") return file.size > 40 * 1024 * 1024 ? "ファイルが大きすぎます" : null; // 変換後の大きさは変換してから見る
  return "画像は JPEG か PNG を選んでください";
}

/** 幅と高さから、9:16 でないときの注意を返す。 */
export function ratioNote(width: number, height: number): string | null {
  if (!(width > 0 && height > 0)) return null;
  return Math.abs(width / height - RATIO) > 0.02 ? "9:16（縦長）ではありません。上下か左右が切れたり、余白が出たりします" : null;
}

async function decode(file: Blob): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D) => void }> {
  const bmp = await createImageBitmap(file);
  return { width: bmp.width, height: bmp.height, draw: (ctx) => ctx.drawImage(bmp, 0, 0) };
}

async function pngToJpeg(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const img = await decode(file);
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  // 透明な所は白で埋める（JPEG は透明を持てない）。
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, img.width, img.height);
  img.draw(ctx);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, sns.IMAGE_MIME, 0.92));
  if (!blob) throw new Error("toBlob failed");
  return { blob, width: img.width, height: img.height };
}

/** 動画の長さと大きさ（幅・高さ）をブラウザの video 要素で測る（送る前に 3〜60 秒を弾くため）。 */
function probeVideo(file: Blob): Promise<{ seconds: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    const done = (fn: () => void): void => {
      URL.revokeObjectURL(url);
      v.removeAttribute("src");
      fn();
    };
    v.preload = "metadata";
    v.onloadedmetadata = () => done(() => resolve({ seconds: v.duration, width: v.videoWidth, height: v.videoHeight }));
    v.onerror = () => done(() => reject(new Error("video unreadable")));
    v.src = url;
  });
}

/** 画像・動画のどちらでも使う入口。動画は長さを測ってから条件（sns.checkVideo）を見る。 */
export async function prepareMedia(file: File): Promise<PrepareResult> {
  if (!file.type.toLowerCase().startsWith("video/")) return prepareImage(file);
  const early = checkSelected(file);
  if (early) return { ok: false, reason: early };
  try {
    const { seconds, width, height } = await probeVideo(file);
    if (!Number.isFinite(seconds)) return { ok: false, reason: "動画の長さが分かりませんでした。別のファイルを選んでください" };
    const check = sns.checkVideo(file.type, file.size, seconds);
    if (!check.ok) return { ok: false, reason: check.reason ?? "この動画は送れません" };
    const note = ratioNote(width, height);
    return { ok: true, image: { blob: file, name: file.name || "story.mp4", notes: note ? [note] : [], width, height, converted: false, seconds } };
  } catch {
    return { ok: false, reason: "動画を読み込めませんでした。別のファイルを選んでください" };
  }
}

export async function prepareImage(file: File): Promise<PrepareResult> {
  const early = checkSelected(file);
  if (early) return { ok: false, reason: early };
  const baseName = file.name.replace(/\.[^.]+$/, "") || "story";
  try {
    if (file.type.toLowerCase() === "image/png") {
      const { blob, width, height } = await pngToJpeg(file);
      const check = sns.checkImage(blob.type || sns.IMAGE_MIME, blob.size);
      if (!check.ok) return { ok: false, reason: `JPEG に変えると${check.reason ?? "大きすぎます"}` };
      const note = ratioNote(width, height);
      return { ok: true, image: { blob, name: `${baseName}.jpg`, notes: ["PNG を JPEG に変えて送ります", ...(note ? [note] : [])], width, height, converted: true } };
    }
    const { width, height } = await decode(file);
    const note = ratioNote(width, height);
    return { ok: true, image: { blob: file, name: file.name || `${baseName}.jpg`, notes: note ? [note] : [], width, height, converted: false } };
  } catch {
    return { ok: false, reason: "画像を読み込めませんでした。別のファイルを選んでください" };
  }
}
