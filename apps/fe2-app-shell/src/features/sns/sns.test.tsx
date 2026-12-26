// SNS投稿のテスト。画面で先に弾く条件（JPEG だけ・8MB 以下・動画は次の段階）、鍵なし・権限なしの出し分け、
// 送る前の確認、送ったあとの記録の進み、api アダプタの送り方（生バイト + ?name=）。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import { sns, type identity } from "@dub/types";
import { describe, expect, it, vi } from "vitest";
import { editorPermissions, FakeAuthProvider, viewerPermissions } from "../../auth/test-support.tsx";
import { createApiClient } from "../../lib/api-client.tsx";
import { createSnsApi, SnsApiProvider, type SnsApi } from "./SnsProvider.tsx";
import { checkSelected, ratioNote } from "./snsImage.ts";
import { SnsScreen } from "./SnsScreen.tsx";

const SENDER = editorPermissions("sns", ["sns:post"]);
const EDIT_ONLY = editorPermissions("sns", []);
const VIEWER = viewerPermissions("sns", []);

const post = (over: Partial<sns.SnsPost> = {}): sns.SnsPost => ({
  id: "snp_1", provider: "instagram", kind: "story_image", originalName: "poster.jpg", contentType: "image/jpeg", sizeBytes: 10,
  status: "published", mode: "live", metaMediaId: "m1", errorCode: null, errorMessage: null, createdBy: "usr_pr",
  createdAt: "2026-12-24T03:00:00.000Z", updatedAt: "2026-12-24T03:00:00.000Z", publishedAt: "2026-12-24T03:01:00.000Z", ...over,
});

function fakeApi(over: Partial<SnsApi> = {}, items: sns.SnsPost[] = [], status: sns.SnsStatus = { mode: "live", configured: true }): SnsApi {
  return {
    status: vi.fn(async () => status),
    list: vi.fn(async () => ({ items })),
    get: vi.fn(async (id: string) => post({ id })),
    sendImageStory: vi.fn(async (_b: Blob, name: string) => post({ id: "snp_new", originalName: name, status: "container_created", publishedAt: null })),
    sendVideoStory: vi.fn(async (_b: Blob, name: string, _s: number) => post({ id: "snp_vid", kind: "story_video", originalName: name, status: "container_created", publishedAt: null })),
    ...over,
  };
}

/** jsdom は動画を読み込めないので、video 要素に src が入った時点で長さ・大きさを返したことにする。 */
function stubVideoMeta(meta: { duration: number; videoWidth: number; videoHeight: number } | "error"): () => void {
  const proto = HTMLVideoElement.prototype;
  const orig = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
  Object.defineProperty(proto, "src", {
    configurable: true,
    set(this: HTMLVideoElement) {
      queueMicrotask(() => {
        if (meta === "error") return void this.onerror?.(new Event("error"));
        Object.defineProperty(this, "duration", { configurable: true, value: meta.duration });
        Object.defineProperty(this, "videoWidth", { configurable: true, value: meta.videoWidth });
        Object.defineProperty(this, "videoHeight", { configurable: true, value: meta.videoHeight });
        this.onloadedmetadata?.(new Event("loadedmetadata"));
      });
    },
  });
  return () => {
    delete (proto as unknown as Record<string, unknown>).src;
    if (orig) Object.defineProperty(HTMLMediaElement.prototype, "src", orig);
  };
}

function mount(api: SnsApi, permissions: readonly identity.PermissionKey[] = SENDER) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <FakeAuthProvider permissions={[...permissions]}>
          <SnsApiProvider value={api}>
            <SnsScreen />
          </SnsApiProvider>
        </FakeAuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const jpeg = (name = "a.jpg", size = 100) => new File([new Uint8Array(size)], name, { type: "image/jpeg" });

describe("画面で先に弾く条件", () => {
  it("JPEG は 8MB まで・PNG は変換してから見る・動画は MP4/MOV の 95MB まで・それ以外は弾く", () => {
    expect(checkSelected({ type: "image/jpeg", size: 1000 })).toBeNull();
    expect(checkSelected({ type: "image/jpeg", size: 8 * 1024 * 1024 + 1 })).toMatch(/8MB/);
    expect(checkSelected({ type: "image/png", size: 5 * 1024 * 1024 })).toBeNull();
    expect(checkSelected({ type: "video/mp4", size: 1000 })).toBeNull();
    expect(checkSelected({ type: "video/quicktime", size: 1000 })).toBeNull();
    expect(checkSelected({ type: "video/mp4", size: sns.VIDEO_MAX_BYTES + 1 })).toMatch(/95MB/);
    expect(checkSelected({ type: "video/webm", size: 1000 })).toMatch(/MP4 か MOV/);
    expect(checkSelected({ type: "image/gif", size: 1000 })).toMatch(/JPEG か PNG/);
  });

  it("9:16 でなければ注意（弾かない）", () => {
    expect(ratioNote(1080, 1920)).toBeNull();
    expect(ratioNote(1920, 1080)).toMatch(/9:16/);
    expect(ratioNote(0, 0)).toBeNull();
  });
});

describe("SNS投稿の画面", () => {
  it("記録の一覧（いつ・だれが・結果）を出す", async () => {
    mount(fakeApi({}, [post(), post({ id: "snp_2", status: "failed", errorMessage: "Media upload has failed", originalName: "b.jpg" })]));
    expect(await screen.findByTestId("fe2-sns-post-snp_1")).toHaveTextContent("送りました");
    expect(screen.getByTestId("fe2-sns-post-snp_2")).toHaveTextContent("Media upload has failed");
    expect(screen.getByTestId("fe2-sns-post-snp_1")).toHaveTextContent("usr_pr");
  });

  it("記録が空なら説明を出す", async () => {
    mount(fakeApi());
    expect(await screen.findByTestId("fe2-sns-empty")).toBeInTheDocument();
  });

  it("鍵なし（configured=false）なら理由を出し、画像を選べず送れない", async () => {
    mount(fakeApi({}, [], { mode: "live", configured: false }));
    // 権限・状態を読み込むあいだは別の文が出るので、「鍵なし」の文になるのを待つ。
    await waitFor(() => expect(screen.getByTestId("fe2-sns-blocked")).toHaveTextContent("鍵なし"));
    expect(screen.getByTestId("fe2-sns-file")).toBeDisabled();
    expect(screen.getByTestId("fe2-sns-send")).toBeDisabled();
  });

  it("sns:post が無い人（編集まで）は理由を出して送れない・閲覧の人も同じ", async () => {
    mount(fakeApi(), EDIT_ONLY);
    expect(await screen.findByTestId("fe2-sns-blocked")).toHaveTextContent("sns:post");
    expect(screen.getByTestId("fe2-sns-send")).toBeDisabled();
  });

  it("閲覧だけの人は記録を見られて、送れない", async () => {
    mount(fakeApi({}, [post()]), VIEWER);
    expect(await screen.findByTestId("fe2-sns-post-snp_1")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-sns-send")).toBeDisabled();
  });

  it("mock のときは「テスト用」と出す", async () => {
    mount(fakeApi({}, [], { mode: "mock", configured: true }));
    expect(await screen.findByTestId("fe2-sns-mock")).toHaveTextContent("Meta には何も送りません");
  });

  it("WebM を選ぶと理由を出して送れない", async () => {
    mount(fakeApi());
    const input = await screen.findByTestId("fe2-sns-file");
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.change(input, { target: { files: [new File(["x"], "m.webm", { type: "video/webm" })] } });
    expect(await screen.findByTestId("fe2-sns-file-error")).toHaveTextContent("MP4 か MOV");
    expect(screen.getByTestId("fe2-sns-send")).toBeDisabled();
  });

  it("動画が 3〜60 秒の外なら理由を出して送れない", async () => {
    const restore = stubVideoMeta({ duration: 90, videoWidth: 1080, videoHeight: 1920 });
    try {
      mount(fakeApi());
      const input = await screen.findByTestId("fe2-sns-file");
      await waitFor(() => expect(input).not.toBeDisabled());
      fireEvent.change(input, { target: { files: [new File([new Uint8Array(10)], "long.mp4", { type: "video/mp4" })] } });
      expect(await screen.findByTestId("fe2-sns-file-error")).toHaveTextContent("3〜60 秒");
      expect(screen.getByTestId("fe2-sns-send")).toBeDisabled();
    } finally {
      restore();
    }
  });

  it("動画は長さを測って、確認のあとに sendVideoStory で送る（画像の送信は呼ばない）", async () => {
    const restore = stubVideoMeta({ duration: 12.5, videoWidth: 1080, videoHeight: 1920 });
    try {
      const api = fakeApi();
      mount(api);
      const input = await screen.findByTestId("fe2-sns-file");
      await waitFor(() => expect(input).not.toBeDisabled());
      fireEvent.change(input, { target: { files: [new File([new Uint8Array(10)], "clip.mp4", { type: "video/mp4" })] } });
      await waitFor(() => expect(screen.getByTestId("fe2-sns-send")).not.toBeDisabled());
      fireEvent.click(screen.getByTestId("fe2-sns-send"));
      fireEvent.click(await screen.findByTestId("fe2-sns-confirm-send"));
      await waitFor(() => expect(api.sendVideoStory).toHaveBeenCalledTimes(1));
      const call = (api.sendVideoStory as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(call[1]).toBe("clip.mp4");
      expect(call[2]).toBe(12.5);
      expect(api.sendImageStory).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("GIF を選ぶと理由を出して送れない", async () => {
    mount(fakeApi());
    const input = await screen.findByTestId("fe2-sns-file");
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.change(input, { target: { files: [new File(["x"], "a.gif", { type: "image/gif" })] } });
    expect(await screen.findByTestId("fe2-sns-file-error")).toHaveTextContent("JPEG か PNG");
  });

  it("8MB 超の JPEG は理由を出して送れない", async () => {
    mount(fakeApi());
    const input = await screen.findByTestId("fe2-sns-file");
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.change(input, { target: { files: [jpeg("big.jpg", 8 * 1024 * 1024 + 1)] } });
    expect(await screen.findByTestId("fe2-sns-file-error")).toHaveTextContent("8MB");
  });
});

describe("送る流れ", () => {
  it("選ぶ → 「送る」の確認が出る → やめるなら送らない・送るなら送って一覧が進む", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1080, height: 1920 }));
    try {
      const sent: sns.SnsPost[] = [];
      const api = fakeApi({
        list: vi.fn(async () => ({ items: [...sent] })),
        sendImageStory: vi.fn(async (_b: Blob, name: string) => {
          const p = post({ id: "snp_new", originalName: name, status: "container_created", publishedAt: null });
          sent.unshift(p);
          return p;
        }),
      });
      mount(api);
      const input = await screen.findByTestId("fe2-sns-file");
      await waitFor(() => expect(input).not.toBeDisabled());
      fireEvent.change(input, { target: { files: [jpeg("poster.jpg")] } });
      const send = screen.getByTestId("fe2-sns-send");
      await waitFor(() => expect(send).not.toBeDisabled());

      fireEvent.click(send);
      expect(screen.getByTestId("fe2-sns-confirm")).toHaveTextContent("公開されます");
      fireEvent.click(screen.getByTestId("fe2-sns-confirm-cancel"));
      expect(api.sendImageStory).not.toHaveBeenCalled(); // 確認でやめたら何も送らない

      fireEvent.click(screen.getByTestId("fe2-sns-send"));
      fireEvent.click(screen.getByTestId("fe2-sns-confirm-send"));
      await waitFor(() => expect(api.sendImageStory).toHaveBeenCalledTimes(1));
      expect((api.sendImageStory as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe("poster.jpg");
      expect(await screen.findByTestId("fe2-sns-post-snp_new")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("9:16 でない画像は注意を出す（送れる）", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1920, height: 1080 }));
    try {
      mount(fakeApi());
      const input = await screen.findByTestId("fe2-sns-file");
      await waitFor(() => expect(input).not.toBeDisabled());
      fireEvent.change(input, { target: { files: [jpeg("wide.jpg")] } });
      expect(await screen.findByTestId("fe2-sns-note")).toHaveTextContent("9:16");
      await waitFor(() => expect(screen.getByTestId("fe2-sns-send")).not.toBeDisabled());
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("api アダプタ（REAL api-client）", () => {
  it("画像は生のバイトで content-type: image/jpeg・?name= つきで POST する", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(post()), { status: 201, headers: { "content-type": "application/json" } }));
    const api = createSnsApi(createApiClient({ baseUrl: "http://gw", fetchImpl: fetchImpl as unknown as typeof fetch }));
    await api.sendImageStory(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" }), "poster 1.jpg");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("http://gw/api/v1/sns/instagram/stories?name=poster+1.jpg");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["content-type"]).toBe("image/jpeg");
    expect(init?.body).toBeInstanceOf(Blob);
  });

  it("一覧・状態・1件のパス", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    const api = createSnsApi(createApiClient({ baseUrl: "http://gw", fetchImpl: fetchImpl as unknown as typeof fetch }));
    await api.status();
    await api.list();
    await api.get("snp_1");
    expect(fetchImpl.mock.calls.map((c) => String((c as unknown as [string])[0]))).toEqual([
      "http://gw/api/v1/sns/instagram/status",
      "http://gw/api/v1/sns/instagram/stories",
      "http://gw/api/v1/sns/instagram/stories/snp_1",
    ]);
  });
});
