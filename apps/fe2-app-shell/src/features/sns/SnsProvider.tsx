// SNS投稿の api アダプタと runtime provider。パスは @dub/types sns が SoT。
// api-gateway の /api/v1/sns/* → sns-service。画像は生のバイト（Blob）で送る（api-client の Blob 送信）。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { sns } from "@dub/types";
import type { ApiClient } from "../../lib/api-client.tsx";

export interface SnsApi {
  status(): Promise<sns.SnsStatus>;
  list(): Promise<sns.SnsPostList>;
  get(id: string): Promise<sns.SnsPost>;
  /** 画像のストーリーを送る（JPEG の Blob）。 */
  sendImageStory(blob: Blob, name: string): Promise<sns.SnsPost>;
  /** 動画のストーリーを送る（MP4/MOV の Blob・長さ（秒）は画面が測った値）。 */
  sendVideoStory(blob: Blob, name: string, seconds: number): Promise<sns.SnsPost>;
}

const api1 = (path: string) => `/api/v1${path}` as `/api/v1/${string}`;

export function createSnsApi(api: ApiClient): SnsApi {
  return {
    status: () => api.request<sns.SnsStatus>({ method: "GET", path: api1(sns.STATUS_PATH) }),
    list: () => api.request<sns.SnsPostList>({ method: "GET", path: api1(sns.STORIES_PATH) }),
    get: (id) => api.request<sns.SnsPost>({ method: "GET", path: api1(`${sns.STORIES_PATH}/${encodeURIComponent(id)}`) }),
    sendImageStory: (blob, name) =>
      api.request<sns.SnsPost, Blob>({
        method: "POST",
        path: api1(sns.STORIES_PATH),
        query: { name },
        body: blob,
        headers: { "content-type": sns.IMAGE_MIME },
      }),
    sendVideoStory: (blob, name, seconds) =>
      api.request<sns.SnsPost, Blob>({
        method: "POST",
        path: api1(sns.STORIES_PATH),
        query: { name, seconds: String(Math.round(seconds * 100) / 100) },
        body: blob,
        headers: { "content-type": blob.type.split(";")[0] || "video/mp4" },
      }),
  };
}

const Ctx = createContext<SnsApi | null>(null);

export function SnsProvider({ api, children }: { api: ApiClient; children: ReactNode }): JSX.Element {
  const value = useMemo(() => createSnsApi(api), [api]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** テスト用: SnsApi を直接注入する。 */
export function SnsApiProvider({ value, children }: { value: SnsApi; children: ReactNode }): JSX.Element {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSnsApi(): SnsApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useSnsApi must be used within <SnsProvider>");
  return ctx;
}
