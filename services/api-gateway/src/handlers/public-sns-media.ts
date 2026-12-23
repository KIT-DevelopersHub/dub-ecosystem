// GET /api/v1/public/sns-media/:postId?exp=&sig= — Meta がインスタのストーリーの画像を取りに来る道。
// ログインなしで読めるのは「署名のついたその1枚・その1時間だけ」。署名と期限の確認は sns-service がやる
// （gateway は署名の鍵を持たない）。ここは入口で形を絞って、s2s で転送するだけ。
//   * GET だけ・postId は snp_ + 英数字・exp は数字・sig は 64 桁の 16 進。違えば同じ 404。
//   * 返すのは画像の中身だけ（Cache-Control: private, no-store）。理由（署名違い・期限切れ・公開済み）は返さない。
import type { Context } from "hono";
import { DUB_HEADERS } from "@dub/http";
import { sns } from "@dub/types";
import type { GatewayEnv } from "../env";
import type { GatewayVariables } from "../context";
import { getRequestId } from "../context";

const SIG_PATTERN = /^[0-9a-f]{64}$/i;
const EXP_PATTERN = /^\d{9,12}$/;

const notFound = (): Response =>
  new Response("not found", { status: 404, headers: { "cache-control": "private, no-store", "content-type": "text/plain" } });

export async function publicSnsMediaHandler(c: Context<{ Bindings: GatewayEnv; Variables: GatewayVariables }>): Promise<Response> {
  const postId = c.req.param("postId") ?? "";
  const exp = c.req.query("exp") ?? "";
  const sig = c.req.query("sig") ?? "";
  if (!sns.POST_ID_PATTERN.test(postId) || !EXP_PATTERN.test(exp) || !SIG_PATTERN.test(sig)) return notFound();

  const res = await c.env.SVC_SNS.fetch(
    new Request(`https://sns-service/sns/internal/media/${postId}?exp=${exp}&sig=${sig}`, {
      method: "GET",
      headers: { [DUB_HEADERS.internal]: "1", [DUB_HEADERS.requestId]: getRequestId(c), [DUB_HEADERS.caller]: "api-gateway" },
    }),
  );
  if (res.status !== 200 || !res.body) return notFound();
  const type = res.headers.get("content-type") ?? "";
  if (type !== sns.IMAGE_MIME) return notFound();
  return new Response(res.body, { status: 200, headers: { "content-type": type, "cache-control": "private, no-store" } });
}
