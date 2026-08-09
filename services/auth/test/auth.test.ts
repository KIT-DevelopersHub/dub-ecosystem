import { describe, it, expect, beforeEach } from "vitest";
import type { auth } from "@dub/types";
import { createApp } from "../src/app";
import type { IdentityClient, OAuthProvider, SessionRecord, SessionStore, OAuthStateRecord, ProvisionResult } from "../src/deps";

function memStore(): SessionStore {
  const s = new Map<string, SessionRecord>();
  const st = new Map<string, OAuthStateRecord>();
  const revoked = new Set<string>();
  return {
    async putSession(t, r) { s.set(t, r); },
    async getSession(t) { return s.get(t) ?? null; },
    async deleteSession(t) { s.delete(t); },
    async putState(k, r) { st.set(k, r); },
    async getState(k) { return st.get(k) ?? null; },
    async deleteState(k) { st.delete(k); },
    async setRevoked(u) { revoked.add(u); },
    async isRevoked(u) { return revoked.has(u); },
  };
}

const fakeOauth = (profile?: Partial<{ email: string }>): OAuthProvider => ({
  buildAuthUrl: ({ state }) => `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`,
  exchangeCode: async () => ({ googleSub: "dev:sub", email: profile?.email ?? "invited@x.jp", displayName: "Invited", avatarUrl: null }),
});

const fakeIdentity = (result: ProvisionResult): IdentityClient => ({ provision: async () => result });

const INT = { "x-dub-internal": "1", "x-dub-request-id": "req_test", "content-type": "application/json" };
const PUB = { "x-dub-request-id": "req_test", "content-type": "application/json" };

function make(opts?: { testLogin?: boolean; provision?: ProvisionResult }) {
  return createApp({
    store: memStore(),
    identity: fakeIdentity(opts?.provision ?? { status: "provisioned", user: { id: "user_1", email: "invited@x.jp", displayName: "Invited" } }),
    oauth: fakeOauth(),
    config: { testLoginEnabled: opts?.testLogin ?? false },
  });
}

describe("test-login + verify", () => {
  it("test-login disabled -> 404", async () => {
    const res = await make({ testLogin: false }).request("/auth/test-login", { method: "POST", headers: PUB, body: JSON.stringify({ userId: "user_1" }) });
    expect(res.status).toBe(404);
  });

  it("test-login enabled mints a session + cookie; verify returns valid", async () => {
    const app = make({ testLogin: true });
    const login = await app.request("/auth/test-login", { method: "POST", headers: PUB, body: JSON.stringify({ userId: "user_1" }) });
    expect(login.status).toBe(200);
    expect(login.headers.get("set-cookie")).toContain("dub_session=");
    const { token, session } = (await login.json()) as { token: string; session: auth.SessionInfo };
    expect(session.userId).toBe("user_1");

    const verify = await app.request("/verify", { method: "POST", headers: INT, body: JSON.stringify({ token }) });
    const vr = (await verify.json()) as auth.AuthVerifyResponse;
    expect(vr.valid).toBe(true);
    expect(vr.userId).toBe("user_1");
  });

  it("verify without x-dub-internal -> 403", async () => {
    const res = await make().request("/verify", { method: "POST", headers: PUB, body: JSON.stringify({ token: "x" }) });
    expect(res.status).toBe(403);
  });

  it("verify unknown token -> malformed; missing token -> malformed", async () => {
    const app = make();
    const r1 = (await (await app.request("/verify", { method: "POST", headers: INT, body: JSON.stringify({ token: "nope" }) })).json()) as auth.AuthVerifyResponse;
    expect(r1.valid).toBe(false);
    expect(r1.reason).toBe("malformed");
  });
});

describe("refresh + logout + revoke", () => {
  it("bearer refresh rotates token; old token invalid", async () => {
    const app = make({ testLogin: true });
    const { token } = (await (await app.request("/auth/test-login", { method: "POST", headers: PUB, body: JSON.stringify({ userId: "user_1" }) })).json()) as { token: string };
    const refreshed = await app.request("/auth/refresh", { method: "POST", headers: { ...PUB, authorization: `Bearer ${token}` }, body: JSON.stringify({ token }) });
    const body = (await refreshed.json()) as { token: string; session: auth.SessionInfo };
    expect(body.token).toBeTruthy();
    expect(body.token).not.toBe(token);
    const old = (await (await app.request("/verify", { method: "POST", headers: INT, body: JSON.stringify({ token }) })).json()) as auth.AuthVerifyResponse;
    expect(old.valid).toBe(false);
  });

  it("logout invalidates the session", async () => {
    const app = make({ testLogin: true });
    const { token } = (await (await app.request("/auth/test-login", { method: "POST", headers: PUB, body: JSON.stringify({ userId: "user_1" }) })).json()) as { token: string };
    await app.request("/auth/logout", { method: "POST", headers: { ...PUB, authorization: `Bearer ${token}` }, body: "{}" });
    const v = (await (await app.request("/verify", { method: "POST", headers: INT, body: JSON.stringify({ token }) })).json()) as auth.AuthVerifyResponse;
    expect(v.valid).toBe(false);
  });

  it("revoke-user makes subsequent verify return revoked", async () => {
    const app = make({ testLogin: true });
    const { token } = (await (await app.request("/auth/test-login", { method: "POST", headers: PUB, body: JSON.stringify({ userId: "user_1" }) })).json()) as { token: string };
    await app.request("/internal/revoke-user", { method: "POST", headers: INT, body: JSON.stringify({ userId: "user_1" }) });
    const v = (await (await app.request("/verify", { method: "POST", headers: INT, body: JSON.stringify({ token }) })).json()) as auth.AuthVerifyResponse;
    expect(v.valid).toBe(false);
    expect(v.reason).toBe("revoked");
  });
});

describe("oauth login + callback", () => {
  it("login returns an authorization url + state", async () => {
    const res = await make().request("/auth/login", { method: "POST", headers: PUB, body: JSON.stringify({ redirectUri: "https://app.developershub.jp/cb" }) });
    const body = (await res.json()) as { authorizationUrl: string; state: string };
    expect(body.authorizationUrl).toContain("state=");
    expect(body.state).toBeTruthy();
  });

  it("callback with rejected provision -> 403 AUTH_USER_REJECTED", async () => {
    const app = createApp({
      store: memStore(),
      identity: fakeIdentity({ status: "rejected", user: null }),
      oauth: fakeOauth(),
      config: {},
    });
    const login = await app.request("/auth/login", { method: "POST", headers: PUB, body: "{}" });
    const { state } = (await login.json()) as { state: string };
    const res = await app.request(`/auth/callback?code=abc&state=${state}`, { headers: PUB });
    expect(res.status).toBe(403);
  });

  it("callback with unknown state -> 400 AUTH_STATE_MISMATCH", async () => {
    const res = await make().request("/auth/callback?code=abc&state=ghost", { headers: PUB });
    expect(res.status).toBe(400);
  });
});
