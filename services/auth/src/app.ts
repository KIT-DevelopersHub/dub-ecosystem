// auth-service Hono app (#2). Opaque session tokens + KV. Entry-point verify
// authority (gateway/MO3 call POST /verify). No @dub/auth-client (avoids self-cycle).
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { DubError, CommonErrorCodes, dubErrorHandler } from "@dub/errors";
import { dubContext, DUB_HEADERS, INTERNAL_MARKER } from "@dub/http";
import { CONTRACT_VERSION, type auth } from "@dub/types";
import { type AuthConfig, DEFAULT_AUTH_CONFIG, type IdentityClient, type OAuthProvider, type SessionRecord, type SessionStore } from "./deps";

export interface AuthDeps {
  store: SessionStore;
  identity: IdentityClient;
  oauth: OAuthProvider;
  config?: Partial<AuthConfig>;
}

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  (globalThis.crypto ?? { getRandomValues: (b: Uint8Array) => b }).getRandomValues(buf);
  let out = "";
  for (const b of buf) out += B64URL[b % 64];
  return out;
}

function extractToken(c: Context): string | null {
  const authz = c.req.header("authorization");
  if (authz && authz.toLowerCase().startsWith("bearer ")) return authz.slice(7).trim();
  const cookie = c.req.header("cookie");
  if (cookie) {
    const m = /(?:^|;\s*)dub_session=([^;]+)/.exec(cookie);
    if (m && m[1]) return decodeURIComponent(m[1]);
  }
  return null;
}

function toSessionInfo(rec: SessionRecord): auth.SessionInfo {
  return { userId: rec.userId, client: rec.client, sessionExpiresAt: rec.expiresAt };
}

export function createApp(deps: AuthDeps) {
  const cfg: AuthConfig = { ...DEFAULT_AUTH_CONFIG, ...deps.config };
  const { store, identity, oauth } = deps;
  const app = new Hono();
  app.onError(dubErrorHandler({ service: "auth-service" }));
  app.use("*", dubContext({ allowGenerate: true }));

  const requireInternal: MiddlewareHandler = async (c, next) => {
    if (c.req.header(DUB_HEADERS.internal) !== INTERNAL_MARKER) throw new DubError(CommonErrorCodes.FORBIDDEN, "internal-only endpoint", { status: 403 });
    await next();
  };

  const mkSession = async (userId: string, client: auth.AuthClient): Promise<{ token: string; rec: SessionRecord }> => {
    const now = Date.now();
    const absTtl = client === "mobile" ? cfg.absoluteTtlSecMobile : cfg.absoluteTtlSecWeb;
    const rec: SessionRecord = { userId, client, issuedAt: now, expiresAt: now + cfg.accessTtlSec * 1000, absoluteExpiresAt: now + absTtl * 1000 };
    const token = randomToken();
    await store.putSession(token, rec);
    return { token, rec };
  };

  const setCookie = (c: Context, token: string): void => {
    c.header("set-cookie", `dub_session=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Domain=${cfg.cookieDomain}; Path=/`);
  };
  const clearCookie = (c: Context): void => {
    c.header("set-cookie", `dub_session=; HttpOnly; Secure; SameSite=Lax; Domain=${cfg.cookieDomain}; Path=/; Max-Age=0`);
  };

  app.get("/internal/health", (c) => {
    c.header("x-dub-contract-version", CONTRACT_VERSION);
    return c.json({ status: "ok", contractVersion: CONTRACT_VERSION });
  });

  // ---- login start (public) ----
  app.post("/auth/login", async (c) => {
    const body = await c.req.json<auth.AuthLoginStartRequest>().catch(() => ({}) as auth.AuthLoginStartRequest);
    const state = randomToken(16);
    const redirectUri = body?.redirectUri ?? cfg.spaBaseUrl;
    await store.putState(state, { codeVerifier: randomToken(24), redirectUri, client: body?.client ?? "web", createdAt: Date.now() });
    return c.json({ authorizationUrl: oauth.buildAuthUrl({ state, redirectUri }), state });
  });

  // ---- callback (public) ----
  app.get("/auth/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) throw new DubError("AUTH_STATE_MISMATCH", "missing code/state", { status: 400 });
    const st = await store.getState(state);
    if (!st) throw new DubError("AUTH_STATE_MISMATCH", "unknown/expired state", { status: 400 });
    await store.deleteState(state);
    let profile;
    try {
      profile = await oauth.exchangeCode({ code });
    } catch (cause) {
      throw new DubError("AUTH_OAUTH_EXCHANGE_FAILED", "google exchange failed", { status: 502, cause });
    }
    const prov = await identity.provision({ email: profile.email, displayName: profile.displayName });
    if (prov.status === "rejected" || !prov.user) throw new DubError("AUTH_USER_REJECTED", "email not invited", { status: 403 });
    const { token } = await mkSession(prov.user.id, st.client);
    setCookie(c, token);
    return c.redirect(`${cfg.spaBaseUrl}/`, 302);
  });

  // ---- verify (internal) ----
  app.post("/verify", requireInternal, async (c) => {
    const body = await c.req.json<auth.AuthVerifyRequest>().catch(() => ({ token: "" }));
    const token = body?.token;
    const deny = (reason: auth.AuthVerifyReason): auth.AuthVerifyResponse => ({ valid: false, userId: null, session: null, reason });
    if (!token) return c.json(deny("malformed"));
    const rec = await store.getSession(token);
    if (!rec) return c.json(deny("malformed"));
    if (await store.isRevoked(rec.userId)) return c.json(deny("revoked"));
    if (Date.now() > rec.expiresAt) return c.json(deny("expired"));
    return c.json<auth.AuthVerifyResponse>({ valid: true, userId: rec.userId, session: toSessionInfo(rec), reason: null });
  });

  // ---- refresh (public; cookie or bearer) ----
  app.post("/auth/refresh", async (c) => {
    const body = await c.req.json<auth.AuthRefreshRequest & { token?: string }>().catch(() => ({}) as auth.AuthRefreshRequest & { token?: string });
    const viaCookie = !c.req.header("authorization") && !body?.token && !body?.refreshToken;
    const token = extractToken(c) ?? body?.token ?? body?.refreshToken ?? null;
    if (!token) throw new DubError("AUTH_INVALID_TOKEN", "no token", { status: 401 });
    const rec = await store.getSession(token);
    if (!rec) throw new DubError("AUTH_INVALID_TOKEN", "unknown session", { status: 401 });
    if (await store.isRevoked(rec.userId)) throw new DubError("AUTH_SESSION_REVOKED", "revoked", { status: 401 });
    if (Date.now() > rec.absoluteExpiresAt) throw new DubError("AUTH_SESSION_REVOKED", "absolute expiry", { status: 401 });
    await store.deleteSession(token); // rotation
    const rotated = await mkSession(rec.userId, rec.client);
    if (viaCookie) {
      setCookie(c, rotated.token);
      return c.json({ session: toSessionInfo(rotated.rec) });
    }
    return c.json({ token: rotated.token, session: toSessionInfo(rotated.rec) });
  });

  // ---- logout (public) ----
  app.post("/auth/logout", async (c) => {
    const body = await c.req.json<{ token?: string }>().catch(() => ({}));
    const token = extractToken(c) ?? body?.token ?? null;
    if (token) await store.deleteSession(token);
    clearCookie(c);
    return c.json({ ok: true });
  });

  // ---- test-login (local/preview only) ----
  app.post("/auth/test-login", async (c) => {
    if (!cfg.testLoginEnabled) throw new DubError(CommonErrorCodes.NOT_FOUND, "not found", { status: 404 });
    const body = await c.req.json<auth.TestLoginRequest>();
    if (!body?.userId) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "userId required", { status: 400 });
    const { token, rec } = await mkSession(body.userId, "web");
    setCookie(c, token);
    return c.json({ token, session: toSessionInfo(rec) });
  });

  // ---- mobile exchange (internal, from MO3) ----
  app.post("/mobile/exchange", requireInternal, async (c) => {
    const body = await c.req.json<auth.MobileExchangeRequest>();
    if (!body?.code) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "code required", { status: 400 });
    let profile;
    try {
      profile = await oauth.exchangeCode({ code: body.code });
    } catch (cause) {
      throw new DubError("AUTH_OAUTH_EXCHANGE_FAILED", "google exchange failed", { status: 502, cause });
    }
    const prov = await identity.provision({ email: profile.email, displayName: profile.displayName });
    if (prov.status === "rejected" || !prov.user) throw new DubError("AUTH_USER_REJECTED", "email not invited", { status: 403 });
    const { token, rec } = await mkSession(prov.user.id, "mobile");
    return c.json({ token, session: toSessionInfo(rec) });
  });

  // ---- revoke-user (internal, from identity) ----
  app.post("/internal/revoke-user", requireInternal, async (c) => {
    const body = await c.req.json<{ userId: string }>();
    if (!body?.userId) throw new DubError(CommonErrorCodes.VALIDATION_FAILED, "userId required", { status: 400 });
    await store.setRevoked(body.userId);
    return c.json({ ok: true });
  });

  return app;
}
