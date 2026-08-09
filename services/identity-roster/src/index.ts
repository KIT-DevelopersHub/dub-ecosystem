// dub-identity-roster Worker entry. Builds real deps (D1 repo + audit Queue) from env.
import type { D1Database, Queue } from "@cloudflare/workers-types";
import { createDbClient } from "@dub/db";
import { publishAudit, type AuditRecordEnvelopeV1 } from "@dub/events";
import { extractContext } from "@dub/http";
import { createD1IdentityRepo } from "./repo";
import { createApp } from "./app";

export interface Env {
  DB: D1Database;
  AUDIT_QUEUE: Queue<AuditRecordEnvelopeV1>;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const ctx = extractContext(request.headers, { allowGenerate: true });
    const db = createDbClient(env.DB, { namespace: "identity", requestId: ctx.requestId });
    const app = createApp({
      repo: createD1IdentityRepo(db),
      audit: (input) => publishAudit(env, input),
    });
    return app.fetch(request, env);
  },
};
