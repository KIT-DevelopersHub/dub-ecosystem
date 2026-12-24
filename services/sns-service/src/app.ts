// Hono app — thin HTTP adapter over SnsService. The gateway strips API_PREFIX and forwards /sns/* here.
// /sns/internal/media/:id is reached only from the gateway's public GET /api/v1/public/sns-media/:postId.
//
// AUTHZ: none in this file. `policyGate` is mounted first and POLICY_TABLE (src/policy-table.ts)
// lists every route below. Do NOT add a permission check to a route or a handler.
import { Hono } from "hono";
import type { Context } from "hono";
import { dubContext, type RequestContext } from "@dub/http";
import { DubError, dubErrorHandler, errors } from "@dub/errors";
import { policyGate, type PolicyGateVars } from "@dub/policy-gate";
import { sns } from "@dub/types";
import { POLICY_TABLE } from "./policy-table";
import { SnsService } from "./service";
import type { AppDeps } from "./types";

function userIdOf(c: Context): string {
  const ctx = c.get("dubCtx" as never) as RequestContext | undefined;
  const userId = (c.get("userId" as never) as string | undefined) ?? ctx?.userId ?? c.req.header("x-dub-user-id");
  if (!userId) throw errors.unauthenticated("x-dub-user-id absent");
  return userId;
}

/**
 * 画像を取り出す。画面は生のバイト（Content-Type: image/jpeg）＋ ?name= で送る（api-client の Blob 送信）。
 * multipart の `file` も受ける。
 */
async function readFile(c: Context): Promise<{ bytes: Uint8Array; name: string; contentType: string }> {
  const ct = c.req.header("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const raw = form.get("file") as unknown;
    if (raw === null || typeof raw === "string" || typeof (raw as { arrayBuffer?: unknown }).arrayBuffer !== "function") {
      throw errors.validationFailed([{ field: "file", reason: "required" }]);
    }
    const f = raw as { arrayBuffer(): Promise<ArrayBuffer>; name?: string; type?: string };
    return { bytes: new Uint8Array(await f.arrayBuffer()), name: f.name || "image.jpg", contentType: f.type || "" };
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength === 0) throw errors.validationFailed([{ field: "file", reason: "required" }]);
  return { bytes, name: c.req.query("name") || "image.jpg", contentType: ct };
}

export function createApp(deps: AppDeps): Hono<{ Variables: PolicyGateVars }> {
  const svc = new SnsService(deps);
  const app = new Hono<{ Variables: PolicyGateVars }>();

  app.onError(dubErrorHandler({ service: "sns-service" }));
  // The authorization layer. First and only — every route below is gated by POLICY_TABLE.
  app.use("*", policyGate({ service: "sns-service", table: POLICY_TABLE, granted: deps.authz }));
  app.use("*", dubContext({ allowGenerate: true }));

  app.get("/internal/health", (c) => c.json({ status: "ok", service: "sns-service" }));

  // Meta が取りに来る 1 枚。署名・期限・状態のどれが違っても同じ 404（理由は返さない）。
  app.get("/sns/internal/media/:id", async (c) => {
    const exp = Number(c.req.query("exp"));
    const sig = c.req.query("sig") ?? "";
    const media = await svc.readMedia(c.req.param("id"), exp, sig);
    if (!media) throw new DubError("NOT_FOUND", "not found", { status: 404 });
    return new Response(media.body as BodyInit, {
      status: 200,
      headers: { "content-type": media.contentType, "cache-control": "private, no-store" },
    });
  });

  app.get("/sns/instagram/status", (c) => c.json(svc.status()));
  app.get("/sns/instagram/stories", async (c) => c.json(await svc.list()));
  app.get("/sns/instagram/stories/:id", async (c) => c.json(await svc.get(c.req.param("id"))));
  app.post("/sns/instagram/stories", async (c) => {
    const userId = userIdOf(c);
    const ct = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (ct.startsWith("video/")) {
      // 動画は生のバイトだけ（multipart だと全部メモリに載るため）。長さは Content-Length と ?seconds=。
      const length = Number(c.req.header("content-length"));
      const seconds = Number(c.req.query("seconds"));
      if (!Number.isFinite(length) || length <= 0) throw errors.validationFailed([{ field: "file", reason: "Content-Length が必要です" }]);
      if (!Number.isFinite(seconds)) throw errors.validationFailed([{ field: "seconds", reason: "動画の長さ（秒）が必要です" }]);
      if (!c.req.raw.body) throw errors.validationFailed([{ field: "file", reason: "required" }]);
      return c.json(
        await svc.createVideoStory({ userId, body: c.req.raw.body, length, contentType: ct, seconds, name: c.req.query("name") || "video.mp4" }),
        201,
      );
    }
    const file = await readFile(c);
    return c.json(await svc.createImageStory({ userId, bytes: file.bytes, contentType: file.contentType, name: file.name }), 201);
  });

  void sns; // 画面と同じ共有の条件（sns.checkImage）は service が使う。
  return app;
}
