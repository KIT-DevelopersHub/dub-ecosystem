// 定例 Meeting の Drive 操作 (議事録・資料のファイルを読む・コピーする・作る)。Drive共有 と同じ Google アカウント
// (resolveDriveCredentials) で動き、スコープも同じ drive だけ。共有の設定はここでは触らない
// (作ったファイルは置き場のフォルダの共有に従い、ロールへの共有は既存の role-grants が持つ)。
import { errors } from "@dub/errors";
import { retryFetch } from "@dub/http";
import { teirei } from "@dub/types";
import { mapGoogleError } from "./drive-client";
import type { TokenProvider } from "./google/token";

export interface DocFile {
  id: string;
  name: string;
  mimeType: string;
}

export interface DocsClient {
  /** 共有アカウントから見えないファイルは NOT_FOUND。 */
  getFile(fileId: string): Promise<DocFile>;
  copyFile(fileId: string, p: { name: string; folderId: string | null }): Promise<DocFile>;
  createFile(p: { name: string; mimeType: string; folderId: string | null }): Promise<DocFile>;
  /** A Google Doc's text (files.export, text/plain). Needs only the drive scope. */
  exportText(fileId: string): Promise<string>;
}

const DRIVE_BASE = "https://www.googleapis.com/drive/v3";
const FIELDS = "id,name,mimeType";

export function createGoogleDocsClient(deps: { token: TokenProvider; fetchImpl?: typeof fetch }): DocsClient {
  const doFetch = deps.fetchImpl ?? ((input: string | URL | Request, init?: RequestInit) => retryFetch(input, init));

  async function call<T>(url: URL, init: RequestInit): Promise<T> {
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("fields", FIELDS);
    const attempt = async (forceRefresh: boolean): Promise<Response> => {
      const token = await deps.token.getAccessToken(forceRefresh ? { forceRefresh: true } : undefined);
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${token}`);
      if (init.body) headers.set("content-type", "application/json");
      try {
        return await doFetch(url.toString(), { ...init, headers });
      } catch (cause) {
        const aborted = cause instanceof Error && cause.name === "AbortError";
        throw aborted ? errors.upstreamTimeout("google", cause) : errors.upstreamUnavailable("google", cause);
      }
    };
    let res = await attempt(false);
    if (res.status === 401) res = await attempt(true);
    if (!res.ok) throw mapGoogleError(res.status, await res.json().catch(() => null));
    return (await res.json()) as T;
  }

  async function exportText(fileId: string): Promise<string> {
    const url = new URL(`${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/export`);
    url.searchParams.set("mimeType", "text/plain");
    const attempt = async (forceRefresh: boolean): Promise<Response> => {
      const token = await deps.token.getAccessToken(forceRefresh ? { forceRefresh: true } : undefined);
      try {
        return await doFetch(url.toString(), { method: "GET", headers: { authorization: `Bearer ${token}` } });
      } catch (cause) {
        const aborted = cause instanceof Error && cause.name === "AbortError";
        throw aborted ? errors.upstreamTimeout("google", cause) : errors.upstreamUnavailable("google", cause);
      }
    };
    let res = await attempt(false);
    if (res.status === 401) res = await attempt(true);
    if (!res.ok) throw mapGoogleError(res.status, await res.json().catch(() => null));
    return await res.text();
  }

  const parents = (folderId: string | null) => (folderId ? { parents: [folderId] } : {});
  return {
    getFile: (fileId) => call<DocFile>(new URL(`${DRIVE_BASE}/files/${encodeURIComponent(fileId)}`), { method: "GET" }),
    copyFile: (fileId, p) =>
      call<DocFile>(new URL(`${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/copy`), { method: "POST", body: JSON.stringify({ name: p.name, ...parents(p.folderId) }) }),
    createFile: (p) => call<DocFile>(new URL(`${DRIVE_BASE}/files`), { method: "POST", body: JSON.stringify({ name: p.name, mimeType: p.mimeType, ...parents(p.folderId) }) }),
    exportText,
  };
}

/** Google が繋がっていない環境 (demo / staging の mock)。見本のテンプレートとフォルダだけを持つ。 */
export const MOCK_MINUTES_TEMPLATE_ID = "mock_teirei_minutes_template";
export const MOCK_SLIDES_TEMPLATE_ID = "mock_teirei_slides_template";
export const MOCK_FOLDER_ID = "mock_teirei_folder";

const mockFiles = new Map<string, DocFile>([
  [MOCK_MINUTES_TEMPLATE_ID, { id: MOCK_MINUTES_TEMPLATE_ID, name: "定例 議事録テンプレート", mimeType: teirei.DOC_MIME.minutes }],
  [MOCK_SLIDES_TEMPLATE_ID, { id: MOCK_SLIDES_TEMPLATE_ID, name: "定例 資料テンプレート", mimeType: teirei.DOC_MIME.slides }],
  [MOCK_FOLDER_ID, { id: MOCK_FOLDER_ID, name: "定例", mimeType: teirei.FOLDER_MIME }],
]);

/** Per isolate (the client is built per request): ids must not repeat between requests. */
let mockSeq = 0;

export function createMockDocsClient(files: Map<string, DocFile> = mockFiles): DocsClient {
  const add = (name: string, mimeType: string): DocFile => {
    const f = { id: `mock_doc_${Date.now().toString(36)}_${++mockSeq}`, name, mimeType };
    files.set(f.id, f);
    return f;
  };
  return {
    async getFile(fileId) {
      const f = files.get(fileId);
      if (!f) throw errors.notFound("drive_file", fileId);
      return f;
    },
    async copyFile(fileId, p) {
      const src = files.get(fileId);
      if (!src) throw errors.notFound("drive_file", fileId);
      return add(p.name, src.mimeType);
    },
    async createFile(p) {
      return add(p.name, p.mimeType);
    },
    async exportText() {
      return "";
    },
  };
}
