import { describe, it, expect } from "vitest";
import { sns } from "@dub/types";
import { signMedia } from "../src/signing";
import { INTERNAL, JPEG, MP4, createMockMetaClient, fakeLiveMeta, get, makeApp, upload, uploadVideo } from "./harness";

const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe("送る前に止まる", () => {
  it("sns:post が無い人は送れない（403）・見るだけはできる", async () => {
    const { app } = await makeApp({ level: "edit", post: false });
    expect((await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).status).toBe(403);
    expect((await app.fetch(get("/sns/instagram/stories"))).status).toBe(200);
  });

  it("鍵なし（live で Meta の鍵が無い）は 409 meta_not_configured・Meta も R2 も触らない", async () => {
    const meta = fakeLiveMeta(false);
    const { app, r2 } = await makeApp({ meta });
    const res = await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }));
    expect(res.status).toBe(409);
    expect(JSON.stringify(await json(res))).toContain("meta_not_configured");
    expect(meta.calls).toEqual([]);
    expect(r2.store.size).toBe(0);
    expect(((await (await app.fetch(get("/sns/instagram/status"))).json()) as sns.SnsStatus).configured).toBe(false);
  });

  it("署名の鍵や公開 URL の元が無くても同じく止まる", async () => {
    const a = await makeApp({ overrides: { signingSecret: undefined } });
    expect((await a.app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).status).toBe(409);
    const b = await makeApp({ overrides: { publicBaseUrl: "" } });
    expect((await b.app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).status).toBe(409);
  });

  it("JPEG 以外・8MB 超・中身が JPEG でない・ファイル無しは 400", async () => {
    const { app, r2, meta } = await makeApp();
    expect((await app.fetch(upload({ bytes: JPEG, type: "image/png" }))).status).toBe(400);
    expect((await app.fetch(upload({ bytes: new Uint8Array(sns.IMAGE_MAX_BYTES + 1).fill(0xff), type: "image/jpeg" }))).status).toBe(400);
    expect((await app.fetch(upload({ bytes: new Uint8Array([1, 2, 3, 4]), type: "image/jpeg" }))).status).toBe(400);
    expect((await app.fetch(upload(null))).status).toBe(400);
    expect(r2.store.size).toBe(0);
    expect((meta as ReturnType<typeof fakeLiveMeta>).calls).toEqual([]);
  });
});

describe("画像のストーリー（live の流れ・Meta は fake）", () => {
  it("作成 → 1分あけて読むと公開まで進む。原本は R2 に残る", async () => {
    const { app, r2, meta, clock } = await makeApp();
    const res = await app.fetch(upload({ bytes: JPEG, type: "image/jpeg", name: "a.jpg" }));
    expect(res.status).toBe(201);
    const post = (await res.json()) as sns.SnsPost;
    expect(post).toMatchObject({ status: "container_created", kind: "story_image", mode: "live", createdBy: "usr_pr", originalName: "a.jpg" });
    expect(post).not.toHaveProperty("r2Key");
    expect(r2.store.has(`sns/${post.id}`)).toBe(true);
    expect((meta as ReturnType<typeof fakeLiveMeta>).calls[0]).toMatch(/^create https:\/\/gw\.example\/api\/v1\/public\/sns-media\/snp_00000001\?exp=\d+&sig=[0-9a-f]{64}$/);

    // 作った直後（最後の確認なし）は一度聞く → FINISHED なら公開
    const done = (await (await app.fetch(get(`/sns/instagram/stories/${post.id}`))).json()) as sns.SnsPost;
    expect(done).toMatchObject({ status: "published", metaMediaId: "media_1" });
    expect(done.publishedAt).not.toBeNull();
    clock.advanceMs(10 * 60_000);
    expect(r2.store.has(`sns/${post.id}`)).toBe(true); // 公開後も消さない
  });

  it("IN_PROGRESS のあいだは待つ・1分以内に読み直しても Meta に聞き直さない", async () => {
    const meta = fakeLiveMeta();
    meta.state = "IN_PROGRESS";
    const { app, clock } = await makeApp({ meta });
    const post = (await (await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).json()) as sns.SnsPost;
    const path = `/sns/instagram/stories/${post.id}`;
    expect(((await (await app.fetch(get(path))).json()) as sns.SnsPost).status).toBe("container_created");
    clock.advanceMs(30_000);
    await app.fetch(get(path));
    expect(meta.calls.filter((c) => c === "status").length).toBe(1);
    clock.advanceMs(40_000);
    meta.state = "FINISHED";
    expect(((await (await app.fetch(get(path))).json()) as sns.SnsPost).status).toBe("published");
  });

  it("5分たっても終わらなければ failed(timeout)", async () => {
    const meta = fakeLiveMeta();
    meta.state = "IN_PROGRESS";
    const { app, clock } = await makeApp({ meta });
    const post = (await (await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).json()) as sns.SnsPost;
    clock.advanceMs(5 * 60_000 + 1000);
    const r = (await (await app.fetch(get(`/sns/instagram/stories/${post.id}`))).json()) as sns.SnsPost;
    expect(r).toMatchObject({ status: "failed", errorCode: "timeout" });
  });

  it("Meta がコンテナ作成を断ったら failed で記録に残る（理由つき）", async () => {
    const meta = fakeLiveMeta();
    meta.failCreate = "Media upload has failed";
    const { app } = await makeApp({ meta });
    const res = await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }));
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ status: "failed", errorCode: "meta_100", errorMessage: "Media upload has failed" });
    const list = (await (await app.fetch(get("/sns/instagram/stories"))).json()) as sns.SnsPostList;
    expect(list.items).toHaveLength(1);
  });

  it("ERROR / EXPIRED は failed", async () => {
    const meta = fakeLiveMeta();
    meta.state = "ERROR";
    const { app } = await makeApp({ meta });
    const post = (await (await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).json()) as sns.SnsPost;
    expect(((await (await app.fetch(get(`/sns/instagram/stories/${post.id}`))).json()) as sns.SnsPost)).toMatchObject({ status: "failed", errorCode: "meta_error" });
  });

  it("同時に2回読まれても publish は1回だけ", async () => {
    const { app, meta } = await makeApp();
    const post = (await (await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).json()) as sns.SnsPost;
    const rs = await Promise.all([1, 2, 3].map(() => app.fetch(get(`/sns/instagram/stories/${post.id}`))));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect((meta as ReturnType<typeof fakeLiveMeta>).calls.filter((c) => c === "publish").length).toBe(1);
  });

  it("存在しない id は 404", async () => {
    const { app } = await makeApp();
    expect((await app.fetch(get("/sns/instagram/stories/snp_nope"))).status).toBe(404);
  });
});

describe("生バイトで送る（画面の送り方）", () => {
  const HEADERS = { "x-dub-user-id": "usr_pr", "x-dub-request-id": "r", "content-type": "image/jpeg" };

  it("Content-Type: image/jpeg + ?name= で送れて、名前が記録に残る", async () => {
    const { app, r2 } = await makeApp();
    const res = await app.fetch(new Request("https://sns/sns/instagram/stories?name=poster.jpg", { method: "POST", body: JPEG, headers: HEADERS }));
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ originalName: "poster.jpg", kind: "story_image" });
    expect(r2.store.size).toBe(1);
  });

  it("空の本文は 400・PNG の type は 400", async () => {
    const { app } = await makeApp();
    expect((await app.fetch(new Request("https://sns/sns/instagram/stories", { method: "POST", headers: HEADERS }))).status).toBe(400);
    expect((await app.fetch(new Request("https://sns/sns/instagram/stories", { method: "POST", body: JPEG, headers: { ...HEADERS, "content-type": "image/png" } }))).status).toBe(400);
  });
});

describe("mock（staging）", () => {
  it("Meta を呼ばずに最後まで通る・記録は mode=mock", async () => {
    const { app } = await makeApp({ meta: createMockMetaClient(), overrides: { statusIntervalMs: 0 } });
    const post = (await (await app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).json()) as sns.SnsPost;
    expect(post.mode).toBe("mock");
    const done = (await (await app.fetch(get(`/sns/instagram/stories/${post.id}`))).json()) as sns.SnsPost;
    expect(done).toMatchObject({ status: "published", mode: "mock", metaMediaId: `mock_media_${post.id}` });
  });
});

describe("Meta が画像を取りに来る道（署名つき・1枚・1時間）", () => {
  const mediaUrl = (id: string, exp: number, sig: string) => `/sns/internal/media/${id}?exp=${exp}&sig=${sig}`;
  async function fresh() {
    const h = await makeApp();
    const post = (await (await h.app.fetch(upload({ bytes: JPEG, type: "image/jpeg" }))).json()) as sns.SnsPost;
    const url = ((h.meta as ReturnType<typeof fakeLiveMeta>).calls[0] as string).replace("create ", "");
    const q = new URL(url).searchParams;
    return { ...h, post, exp: Number(q.get("exp")), sig: q.get("sig")! };
  }

  it("正しい署名なら JPEG を返す（no-store）", async () => {
    const { app, post, exp, sig } = await fresh();
    const res = await app.fetch(get(mediaUrl(post.id, exp, sig), INTERNAL));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);
  });

  it("署名が違う・別の投稿の署名・期限切れ・公開済みは全部 404", async () => {
    const { app, post, exp, sig, clock } = await fresh();
    expect((await app.fetch(get(mediaUrl(post.id, exp, "0".repeat(64)), INTERNAL))).status).toBe(404);
    expect((await app.fetch(get(mediaUrl(post.id, exp + 1, sig), INTERNAL))).status).toBe(404); // exp を延ばしても通らない
    const other = await signMedia("test-signing-secret", "snp_99999999", exp);
    expect((await app.fetch(get(mediaUrl(post.id, exp, other), INTERNAL))).status).toBe(404);
    // 公開済み
    await app.fetch(get(`/sns/instagram/stories/${post.id}`));
    expect((await app.fetch(get(mediaUrl(post.id, exp, sig), INTERNAL))).status).toBe(404);
    clock.advanceMs(2 * 60 * 60_000);
  });

  it("期限（1時間）を過ぎたら 404", async () => {
    const { app, post, exp, sig, clock } = await fresh();
    clock.advanceMs(sns.MEDIA_URL_TTL_SECONDS * 1000 + 2000);
    expect((await app.fetch(get(mediaUrl(post.id, exp, sig), INTERNAL))).status).toBe(404);
  });

  it("internal の印が無ければ 403（外から直接は読めない）", async () => {
    const { app, post, exp, sig } = await fresh();
    expect((await app.fetch(get(mediaUrl(post.id, exp, sig)))).status).toBe(403);
  });
});

describe("動画のストーリー", () => {
  it("作成 → 公開まで進む。原本は R2 に残り、Meta には video で頼む", async () => {
    const { app, r2, meta } = await makeApp();
    const res = await app.fetch(uploadVideo(MP4));
    expect(res.status).toBe(201);
    const post = (await res.json()) as sns.SnsPost;
    expect(post).toMatchObject({ kind: "story_video", status: "container_created", contentType: "video/mp4", sizeBytes: MP4.byteLength, originalName: "clip.mp4" });
    expect(Array.from(r2.store.get(`sns/${post.id}`)!.bytes)).toEqual(Array.from(MP4));
    expect(r2.store.get(`sns/${post.id}`)!.contentType).toBe("video/mp4");
    expect((meta as ReturnType<typeof fakeLiveMeta>).calls[0]).toMatch(/^create https:\/\/gw\.example\/api\/v1\/public\/sns-media\//);
    const done = (await (await app.fetch(get(`/sns/instagram/stories/${post.id}`))).json()) as sns.SnsPost;
    expect(done.status).toBe("published");
  });

  it("Meta が取りに来る道は動画の種類で返す", async () => {
    const { app, deps } = await makeApp();
    const post = (await (await app.fetch(uploadVideo(MP4))).json()) as sns.SnsPost;
    const exp = Math.floor(Date.parse(deps.now()) / 1000) + 600;
    const sig = await signMedia("test-signing-secret", post.id, exp);
    const res = await app.fetch(get(`/sns/internal/media/${post.id}?exp=${exp}&sig=${sig}`, INTERNAL));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
  });

  it("MP4/MOV 以外・中身が違う・長さが範囲外・長さ未指定・空・上限超は 400（R2・Meta は触らない）", async () => {
    const { app, r2, meta } = await makeApp();
    expect((await app.fetch(uploadVideo(MP4, { type: "video/webm" }))).status).toBe(400);
    expect((await app.fetch(uploadVideo(new Uint8Array(20).fill(7)))).status).toBe(400);
    expect((await app.fetch(uploadVideo(MP4, { seconds: 2 }))).status).toBe(400);
    expect((await app.fetch(uploadVideo(MP4, { seconds: 61 }))).status).toBe(400);
    expect((await app.fetch(uploadVideo(MP4, { seconds: null }))).status).toBe(400);
    expect((await app.fetch(uploadVideo(MP4, { length: sns.VIDEO_MAX_BYTES + 1 }))).status).toBe(400);
    expect(r2.store.size).toBe(0);
    expect((meta as ReturnType<typeof fakeLiveMeta>).calls).toEqual([]);
  });

  it("鍵なしは動画も 409。sns:post が無ければ 403", async () => {
    const a = await makeApp({ meta: fakeLiveMeta(false) });
    expect((await a.app.fetch(uploadVideo(MP4))).status).toBe(409);
    expect(a.r2.store.size).toBe(0);
    const b = await makeApp({ post: false });
    expect((await b.app.fetch(uploadVideo(MP4))).status).toBe(403);
  });
});
