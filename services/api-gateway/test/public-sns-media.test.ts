import { describe, it, expect } from "vitest";
import { createApp } from "../src/app";
import { makeEnv, fakeBinding, execCtx, validSession, authBinding } from "./helpers";

const NO_RL = { rateLimiter: { check: async () => ({ allowed: true, limit: 1e9, remaining: 1e9, retryAfterSec: 0, resetEpochSec: 0 }) } };
const SIG = "a".repeat(64);
const ID = "snp_01HXYZABCDEF0123456789ABCD";
const url = (id = ID, q = `exp=1798000000&sig=${SIG}`) => `https://x/api/v1/public/sns-media/${id}?${q}`;
const jpeg = () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200, headers: { "content-type": "image/jpeg" } });

describe("GET /api/v1/public/sns-media/:postId", () => {
  it("ログインなしで通り、sns-service の internal へ s2s で転送して JPEG だけ返す（no-store）", async () => {
    const sns = fakeBinding(jpeg);
    const res = await createApp(NO_RL).fetch(new Request(url()), makeEnv({ SVC_SNS: sns.fetcher }), execCtx);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    expect(sns.requests).toHaveLength(1);
    const fwd = sns.requests[0]!;
    expect(fwd.method).toBe("GET");
    expect(new URL(fwd.url).pathname).toBe(`/sns/internal/media/${ID}`);
    expect(new URL(fwd.url).search).toBe(`?exp=1798000000&sig=${SIG}`);
    expect(fwd.headers.get("x-dub-internal")).toBeTruthy();
  });

  it.each([
    ["postId が違う形", url("snp_../../x")],
    ["postId が snp_ で始まらない", url("file_01HXYZABCDEF")],
    ["exp が数字でない", url(ID, `exp=abc&sig=${SIG}`)],
    ["sig が短い", url(ID, "exp=1798000000&sig=abc")],
    ["sig が無い", url(ID, "exp=1798000000")],
  ])("%s → 404 で sns-service を呼ばない", async (_n, u) => {
    const sns = fakeBinding(jpeg);
    const res = await createApp(NO_RL).fetch(new Request(u), makeEnv({ SVC_SNS: sns.fetcher }), execCtx);
    expect(res.status).toBe(404);
    expect(sns.requests).toHaveLength(0);
  });

  it("sns-service が 404（署名違い・期限切れ・公開済み）なら同じ 404、JPEG 以外が返っても 404", async () => {
    const nf = fakeBinding(() => new Response("{}", { status: 404 }));
    expect((await createApp(NO_RL).fetch(new Request(url()), makeEnv({ SVC_SNS: nf.fetcher }), execCtx)).status).toBe(404);
    const html = fakeBinding(() => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }));
    expect((await createApp(NO_RL).fetch(new Request(url()), makeEnv({ SVC_SNS: html.fetcher }), execCtx)).status).toBe(404);
  });

  it("GET 以外は通らない", async () => {
    const sns = fakeBinding(jpeg);
    const res = await createApp(NO_RL).fetch(new Request(url(), { method: "POST" }), makeEnv({ SVC_SNS: sns.fetcher }), execCtx);
    expect(res.status).not.toBe(200);
    expect(sns.requests).toHaveLength(0);
  });
});

describe("/api/v1/sns/* (proxy)", () => {
  function setup() {
    const sns = fakeBinding((req) => new Response(JSON.stringify({ path: new URL(req.url).pathname }), { status: 200, headers: { "content-type": "application/json" } }));
    const env = makeEnv({ SVC_AUTH: authBinding(validSession("usr_9")).fetcher, SVC_SNS: sns.fetcher });
    const call = (path: string, init: RequestInit = {}) =>
      createApp(NO_RL).fetch(new Request(`https://api.developershub.jp${path}`, { ...init, headers: { authorization: "Bearer t", ...init.headers } }), env, execCtx);
    return { sns, call };
  }

  it("セッションがあれば sns-service の /sns/* に届く（API_PREFIX だけ外す）", async () => {
    const { sns, call } = setup();
    const res = await call("/api/v1/sns/instagram/stories");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { path: string }).path).toBe("/sns/instagram/stories");
    expect(sns.requests).toHaveLength(1);
  });

  it("/sns/internal/ は外から 404 で sns-service に届かない", async () => {
    const { sns, call } = setup();
    expect((await call(`/api/v1/sns/internal/media/${ID}?exp=1&sig=${SIG}`)).status).toBe(404);
    expect(sns.requests).toHaveLength(0);
  });

  it("セッションが無ければ 401", async () => {
    const sns = fakeBinding(() => new Response("{}"));
    const env = makeEnv({ SVC_AUTH: authBinding({ valid: false, userId: null, session: null, reason: "expired" } as never).fetcher, SVC_SNS: sns.fetcher });
    const res = await createApp(NO_RL).fetch(new Request("https://api.developershub.jp/api/v1/sns/instagram/stories"), env, execCtx);
    expect(res.status).toBe(401);
    expect(sns.requests).toHaveLength(0);
  });
});
