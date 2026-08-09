// dub-auth Worker entry. KV-backed session store + Google OAuth + identity provision.
import type { KVNamespace, Fetcher } from "@cloudflare/workers-types";
import { DubError } from "@dub/errors";
import { createServiceClient, extractContext, newRequestId } from "@dub/http";
import { createApp } from "./app";
import type { IdentityClient, OAuthProvider, SessionRecord, SessionStore, OAuthStateRecord, ProvisionResult } from "./deps";

export interface Env {
  KV_SESSION: KVNamespace;
  SVC_IDENTITY: Fetcher;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_OAUTH_REDIRECT?: string;
  DUB_TEST_LOGIN?: string; // "1" in local/preview only
  COOKIE_DOMAIN?: string;
  SPA_BASE_URL?: string;
}

function kvStore(kv: KVNamespace): SessionStore {
  const REVOKED_TTL = 60 * 60 * 24 * 180;
  return {
    async putSession(token, rec) {
      const ttl = Math.max(60, Math.ceil((rec.absoluteExpiresAt - Date.now()) / 1000));
      await kv.put(`session:${token}`, JSON.stringify(rec), { expirationTtl: ttl });
    },
    async getSession(token) {
      return (await kv.get(`session:${token}`, "json")) as SessionRecord | null;
    },
    async deleteSession(token) {
      await kv.delete(`session:${token}`);
    },
    async putState(state, rec) {
      await kv.put(`oauth_state:${state}`, JSON.stringify(rec), { expirationTtl: 600 });
    },
    async getState(state) {
      return (await kv.get(`oauth_state:${state}`, "json")) as OAuthStateRecord | null;
    },
    async deleteState(state) {
      await kv.delete(`oauth_state:${state}`);
    },
    async setRevoked(userId) {
      await kv.put(`revoked_user:${userId}`, "1", { expirationTtl: REVOKED_TTL });
    },
    async isRevoked(userId) {
      return (await kv.get(`revoked_user:${userId}`)) === "1";
    },
  };
}

// STUB (9-B / OAuth secrets pending): real token exchange is wired in a later wave.
function googleOAuth(env: Env): OAuthProvider {
  return {
    buildAuthUrl({ state, redirectUri }) {
      const p = new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID ?? "STUB_CLIENT_ID",
        redirect_uri: env.GOOGLE_OAUTH_REDIRECT ?? redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state,
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${p.toString()}`;
    },
    async exchangeCode() {
      throw new DubError("AUTH_OAUTH_EXCHANGE_FAILED", "google token exchange not configured (STUB)", { status: 502 });
    },
  };
}

function identityClient(binding: Fetcher): IdentityClient {
  const client = createServiceClient(binding, { service: "identity-roster", caller: "auth-service" });
  return {
    async provision(input) {
      return client.post<ProvisionResult>({ requestId: newRequestId() }, "/users/provision", input);
    },
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    extractContext(request.headers, { allowGenerate: true });
    const app = createApp({
      store: kvStore(env.KV_SESSION),
      identity: identityClient(env.SVC_IDENTITY),
      oauth: googleOAuth(env),
      config: {
        testLoginEnabled: env.DUB_TEST_LOGIN === "1",
        ...(env.COOKIE_DOMAIN ? { cookieDomain: env.COOKIE_DOMAIN } : {}),
        ...(env.SPA_BASE_URL ? { spaBaseUrl: env.SPA_BASE_URL } : {}),
      },
    });
    return app.fetch(request, env);
  },
};
