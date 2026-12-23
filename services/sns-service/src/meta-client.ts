// Meta (Instagram Graph API) の呼び出し。live は本物・mock は何も送らずダミーを返す（staging）。
// live は鍵が来る前なので、実際の Meta には一度もつないでいない（藤原さんの確かめ B-4 のとおり、
// ストーリーの状態確認の間隔・手順は試し送信で確かめる）。
export type ContainerState = "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";

export interface MetaError {
  code: string;
  message: string;
}

export class MetaCallError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface MetaClient {
  readonly mode: "live" | "mock";
  /** 鍵が入っているか。false なら送る前に止める。 */
  readonly configured: boolean;
  createStoryContainer(input: { kind: "image" | "video"; mediaUrl: string; postId: string }): Promise<{ containerId: string }>;
  getContainerState(containerId: string): Promise<{ state: ContainerState; detail?: string }>;
  publish(containerId: string, postId: string): Promise<{ mediaId: string }>;
}

/** Meta を呼ばない版。状態は一通り通る（作成 → FINISHED → 公開）。 */
export function createMockMetaClient(): MetaClient {
  return {
    mode: "mock",
    configured: true,
    async createStoryContainer({ postId }) {
      return { containerId: `mock_container_${postId}` };
    },
    async getContainerState() {
      return { state: "FINISHED" };
    },
    async publish(_containerId, postId) {
      return { mediaId: `mock_media_${postId}` };
    },
  };
}

export interface LiveOptions {
  igUserId: string | undefined;
  token: string | undefined;
  graphBase: string;
  fetchImpl?: typeof fetch;
}

/** 本物の Meta 版。鍵（igUserId / token）が無いときは configured=false で、呼ぶと必ず止まる。 */
export function createLiveMetaClient(opts: LiveOptions): MetaClient {
  const configured = Boolean(opts.igUserId && opts.token);
  const f = opts.fetchImpl ?? fetch;
  const call = async (method: "GET" | "POST", path: string, params: Record<string, string>): Promise<Record<string, unknown>> => {
    if (!configured) throw new MetaCallError("meta_not_configured", "Meta の鍵がまだ入っていません");
    const url = new URL(`${opts.graphBase}${path}`);
    const body = new URLSearchParams({ ...params, access_token: opts.token! });
    let res: Response;
    if (method === "GET") {
      for (const [k, v] of body) url.searchParams.set(k, v);
      res = await f(url.toString(), { method });
    } else {
      res = await f(url.toString(), { method, body, headers: { "content-type": "application/x-www-form-urlencoded" } });
    }
    const json = (await res.json().catch(() => ({}))) as { error?: { code?: number | string; message?: string } } & Record<string, unknown>;
    if (!res.ok || json.error) {
      // トークンはメッセージに入れない（Meta の error.message は鍵を含まないが、念のため URL は載せない）。
      throw new MetaCallError(`meta_${json.error?.code ?? res.status}`, String(json.error?.message ?? `Meta returned ${res.status}`));
    }
    return json;
  };
  return {
    mode: "live",
    configured,
    async createStoryContainer({ kind, mediaUrl }) {
      const params: Record<string, string> = { media_type: "STORIES" };
      params[kind === "image" ? "image_url" : "video_url"] = mediaUrl;
      const json = await call("POST", `/${opts.igUserId}/media`, params);
      return { containerId: String(json.id) };
    },
    async getContainerState(containerId) {
      const json = await call("GET", `/${containerId}`, { fields: "status_code,status" });
      const state = String(json.status_code ?? "IN_PROGRESS") as ContainerState;
      return { state, ...(json.status ? { detail: String(json.status) } : {}) };
    },
    async publish(containerId) {
      const json = await call("POST", `/${opts.igUserId}/media_publish`, { creation_id: containerId });
      return { mediaId: String(json.id) };
    },
  };
}
