// AppDeps wiring from the runtime env.
import { createDbClient, newId, nowIso } from "@dub/db";
import { sharedAuthzGranter } from "@dub/policy-gate";
import { consoleSink } from "@dub/observability";
import { createLiveMetaClient, createMockMetaClient } from "./meta-client";
import { createD1SnsRepo } from "./repo";
import type { Env } from "./env";
import type { AppDeps } from "./types";

const DEFAULT_GRAPH_BASE = "https://graph.instagram.com/v21.0";

export function buildDeps(env: Env, requestId?: string): AppDeps {
  const db = createDbClient(env.DB, {
    namespace: "sns",
    ...(requestId ? { requestId } : {}),
    logger: (e) =>
      consoleSink({ level: "debug", message: "db", service: "sns-service", fields: { sql: e.sql, ms: e.durationMs } }),
  });
  const mock = env.SNS_META_MODE === "mock";
  return {
    repo: createD1SnsRepo(db),
    authz: sharedAuthzGranter(env, env.SVC_IDENTITY, { caller: "sns-service", ...(requestId ? { requestId } : {}) }),
    r2: env.R2_FILES,
    meta: mock
      ? createMockMetaClient()
      : createLiveMetaClient({ igUserId: env.META_IG_USER_ID, token: env.META_IG_TOKEN, graphBase: env.SNS_META_GRAPH_BASE ?? DEFAULT_GRAPH_BASE }),
    // mock のときも署名は本物と同じ道を通す（鍵は別でよい）。無ければ「鍵なし」で止まる。
    signingSecret: env.SNS_MEDIA_SIGNING_SECRET,
    publicBaseUrl: (env.SNS_PUBLIC_BASE_URL ?? "").replace(/\/+$/, ""),
    now: nowIso,
    newId: () => newId("snp"),
    statusIntervalMs: mock ? 0 : 60_000,
    giveUpAfterMs: 5 * 60_000,
  };
}
