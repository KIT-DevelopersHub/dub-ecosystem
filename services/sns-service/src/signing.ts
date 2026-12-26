// 署名つき URL。見られるのは「投稿1件・1時間」だけ。HMAC-SHA256(postId + "." + exp)。
const enc = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 長さに関わらず同じ時間で比べる。 */
function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function signMedia(secret: string, postId: string, exp: number): Promise<string> {
  return hmacHex(secret, `${postId}.${exp}`);
}

export type MediaVerdict = "ok" | "bad_signature" | "expired";

export async function verifyMedia(secret: string, postId: string, exp: number, sig: string, nowSec: number): Promise<MediaVerdict> {
  if (!Number.isFinite(exp)) return "bad_signature";
  const expected = await signMedia(secret, postId, exp);
  if (!safeEqual(expected, sig.toLowerCase())) return "bad_signature";
  return nowSec > exp ? "expired" : "ok";
}
