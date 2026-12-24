// Test harness: drives the real Hono app over the REAL D1 repo on node:sqlite with every infra
// migration applied (so the SQL is exercised too). R2 is an in-memory fake. Meta is a fake or the mock.
import { createDbClient } from "@dub/db";
import { policy } from "@dub/types";
import type { identity } from "@dub/types";
import type { PermissionGranter } from "@dub/policy-gate";
import { memoryD1 } from "../../../infra/d1/src/node-d1";
import { applyAll } from "../../../infra/d1/src/apply";
import { createApp } from "../src/app";
import { createD1SnsRepo } from "../src/repo";
import { createMockMetaClient, type ContainerState, type MetaClient } from "../src/meta-client";
import type { AppDeps } from "../src/types";

export const fakeAuthz =
  (granted: Set<identity.PermissionKey>): PermissionGranter =>
  async (_u, _o, keys) =>
    keys.filter((k) => granted.has(k));

export const grantsFor = (level: policy.AppAccessLevel, extra: identity.PermissionKey[] = []): Set<identity.PermissionKey> =>
  new Set([...(level === "none" ? [] : policy.keysForAppLevel("sns", level)), ...extra]);

export class FakeR2 {
  store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  async put(key: string, value: Uint8Array | ReadableStream<Uint8Array>, opts?: { httpMetadata?: { contentType?: string } }) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(await new Response(value).arrayBuffer());
    this.store.set(key, { bytes, contentType: opts?.httpMetadata?.contentType });
  }
  async get(key: string) {
    const o = this.store.get(key);
    return o ? { body: new Blob([o.bytes]).stream() } : null;
  }
}

export interface FakeMeta extends MetaClient {
  calls: string[];
  state: ContainerState;
  failCreate: string | null;
}

export function fakeLiveMeta(configured = true): FakeMeta {
  const m: FakeMeta = {
    mode: "live",
    configured,
    calls: [],
    state: "FINISHED",
    failCreate: null,
    async createStoryContainer({ mediaUrl }) {
      m.calls.push(`create ${mediaUrl}`);
      if (m.failCreate) throw new (await import("../src/meta-client")).MetaCallError("meta_100", m.failCreate);
      return { containerId: "ctr_1" };
    },
    async getContainerState() {
      m.calls.push("status");
      return { state: m.state };
    },
    async publish() {
      m.calls.push("publish");
      return { mediaId: "media_1" };
    },
  };
  return m;
}

export async function makeApp(opts: { level?: policy.AppAccessLevel; post?: boolean; meta?: MetaClient; overrides?: Partial<AppDeps> } = {}) {
  const { db } = memoryD1();
  await applyAll(db);
  const client = createDbClient(db, { namespace: "sns" });
  let now = "2026-12-24T03:00:00.000Z";
  let seq = 0;
  const r2 = new FakeR2();
  const meta = opts.meta ?? fakeLiveMeta();
  const deps: AppDeps = {
    repo: createD1SnsRepo(client),
    authz: fakeAuthz(grantsFor(opts.level ?? "edit", opts.post === false ? [] : ["sns:post"])),
    r2: r2 as unknown as AppDeps["r2"],
    meta,
    signingSecret: "test-signing-secret",
    publicBaseUrl: "https://gw.example",
    now: () => now,
    newId: () => `snp_${String(++seq).padStart(8, "0")}`,
    statusIntervalMs: 60_000,
    giveUpAfterMs: 5 * 60_000,
    ...opts.overrides,
  };
  return {
    app: createApp(deps),
    deps,
    r2,
    meta,
    clock: { set: (iso: string) => (now = iso), advanceMs: (ms: number) => (now = new Date(Date.parse(now) + ms).toISOString()) },
  };
}

export { createMockMetaClient };

const USER = { "x-dub-user-id": "usr_pr", "x-dub-request-id": "req_test" };
export const INTERNAL = { "x-dub-internal": "1", "x-dub-request-id": "req_test" };

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

export function get(path: string, headers: Record<string, string> = USER): Request {
  return new Request(`https://sns${path}`, { headers });
}

export function upload(file: { bytes: Uint8Array; type: string; name?: string } | null, headers: Record<string, string> = USER): Request {
  const form = new FormData();
  if (file) form.set("file", new File([file.bytes], file.name ?? "story.jpg", { type: file.type }));
  return new Request("https://sns/sns/instagram/stories", { method: "POST", body: form, headers });
}

/** ftyp つきの小さな MP4 もどき（中身の見分けだけ通る）。 */
export const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 1, 2, 3, 4]);

export function uploadVideo(
  bytes: Uint8Array,
  opts: { type?: string; seconds?: number | null; length?: number; headers?: Record<string, string> } = {},
): Request {
  const q = new URLSearchParams({ name: "clip.mp4" });
  if (opts.seconds !== null) q.set("seconds", String(opts.seconds ?? 10));
  return new Request(`https://sns/sns/instagram/stories?${q}`, {
    method: "POST",
    body: bytes,
    headers: { ...(opts.headers ?? USER), "content-type": opts.type ?? "video/mp4", "content-length": String(opts.length ?? bytes.byteLength) },
  });
}
