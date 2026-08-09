// auth-service dependency interfaces (KV session store, OAuth provider, identity
// provision client). Injected so the app is testable without KV/Google.
import type { auth } from "@dub/types";

export interface SessionRecord {
  userId: string;
  client: auth.AuthClient;
  issuedAt: number; // epoch ms
  expiresAt: number; // access expiry (epoch ms)
  absoluteExpiresAt: number; // refresh-impossible after this (epoch ms)
}

export interface OAuthStateRecord {
  codeVerifier: string;
  redirectUri: string;
  client: auth.AuthClient;
  createdAt: number;
}

export interface SessionStore {
  putSession(token: string, rec: SessionRecord): Promise<void>;
  getSession(token: string): Promise<SessionRecord | null>;
  deleteSession(token: string): Promise<void>;
  putState(state: string, rec: OAuthStateRecord): Promise<void>;
  getState(state: string): Promise<OAuthStateRecord | null>;
  deleteState(state: string): Promise<void>;
  setRevoked(userId: string): Promise<void>;
  isRevoked(userId: string): Promise<boolean>;
}

export interface OAuthProfile {
  googleSub: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
}
export interface OAuthProvider {
  buildAuthUrl(input: { state: string; redirectUri: string }): string;
  exchangeCode(input: { code: string }): Promise<OAuthProfile>;
}

export interface ProvisionResult {
  status: "existing" | "provisioned" | "rejected";
  user: { id: string; email: string; displayName: string } | null;
}
export interface IdentityClient {
  provision(input: { email: string; displayName: string; githubLogin?: string }): Promise<ProvisionResult>;
}

export interface AuthConfig {
  testLoginEnabled: boolean; // true only in local/preview
  cookieDomain: string; // e.g. ".developershub.jp"
  accessTtlSec: number; // default 3600
  absoluteTtlSecWeb: number; // 30d
  absoluteTtlSecMobile: number; // 180d
  spaBaseUrl: string; // SPA redirect target for callback
}

export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  testLoginEnabled: false,
  cookieDomain: ".developershub.jp",
  accessTtlSec: 3600,
  absoluteTtlSecWeb: 60 * 60 * 24 * 30,
  absoluteTtlSecMobile: 60 * 60 * 24 * 180,
  spaBaseUrl: "https://app.developershub.jp",
};
