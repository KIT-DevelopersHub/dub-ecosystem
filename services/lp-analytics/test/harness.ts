// Test harness: drives the real Hono app over either the in-memory repo or the REAL D1
// repo on node:sqlite with every infra migration applied (so the SQL is exercised too).
import type { PermissionGranter } from "@dub/policy-gate";
import { createDbClient } from "@dub/db";
import type { identity } from "@dub/types";
import { policy } from "@dub/types";
import { memoryD1 } from "../../../infra/d1/src/node-d1";
import { applyAll } from "../../../infra/d1/src/apply";
import { createApp } from "../src/app";
import { createD1LpRepo } from "../src/d1-repo";
import { InMemoryLpRepo } from "../src/memory-repo";
import type { SiteTrafficSource } from "../src/site-traffic";
import type { AppDeps, LpRepo } from "../src/types";

/** The policy gate asks "which of these keys does the caller hold?": answer from a fixed set. */
export function fakeAuthz(granted: Set<identity.PermissionKey>): PermissionGranter {
  return async (_userId, _orgId, keys) => keys.filter((k) => granted.has(k));
}

export const grants = (level: policy.AppAccessLevel): Set<identity.PermissionKey> =>
  new Set(level === "none" ? [] : policy.keysForAppLevel("lp", level));

export type RepoKind = "memory" | "d1";

export async function makeRepo(kind: RepoKind): Promise<LpRepo> {
  if (kind === "memory") return new InMemoryLpRepo();
  const { db } = memoryD1();
  await applyAll(db);
  return createD1LpRepo(createDbClient(db, { namespace: "lp" }));
}

export interface Clock {
  set(iso: string): void;
}

export async function makeApp(
  kind: RepoKind,
  level: policy.AppAccessLevel = "edit",
  dailyVisitCap = 5000,
  siteTraffic: SiteTrafficSource | null = null,
  extraGrants: identity.PermissionKey[] = [],
  overrides: Partial<AppDeps> = {},
) {
  let now = "2026-10-07T03:00:00.000Z";
  let seq = 0;
  // ULID-like monotonic ids so "newest first by id" holds like production.
  const id = (p: string) => `${p}_${String(seq++).padStart(8, "0")}`;
  const repo = await makeRepo(kind);
  const deps: AppDeps = {
    repo,
    authz: fakeAuthz(new Set([...grants(level), ...extraGrants])),
    orgId: "org_devhub",
    lpBaseUrl: "https://hokuriku-it-conf.com",
    now: () => now,
    newLinkId: () => id("lnk"),
    newVisitId: () => id("lpv"),
    dailyVisitCap,
    siteTraffic,
    newTicketTypeId: () => id("tkt"),
    newOrderId: () => id("tko"),
    newCouponId: () => id("tkc"),
    dailyCheckoutCap: 300,
    stripe: null,
    stripeWebhookSecret: null,
    armReconcile: null,
    newProposalId: () => id("lpp"),
    dailyProposalCap: 200,
    ...overrides,
  };
  const app = createApp(deps);
  const clock: Clock = { set: (iso) => (now = iso) };
  return { app, repo, clock, deps };
}

const USER = { "x-dub-user-id": "usr_admin", "x-dub-request-id": "req_test" };

export function get(path: string, headers: Record<string, string> = USER): Request {
  return new Request(`https://lp${path}`, { headers });
}

export function send(method: string, path: string, body: unknown, headers: Record<string, string> = USER): Request {
  return new Request(`https://lp${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export function ingest(body: Record<string, unknown>): Request {
  return send("POST", "/lp/internal/visits", { device: "mobile", visitorKey: "v1", ...body }, {
    "x-dub-internal": "1",
    "x-dub-user-id": "system:public-lp-visit",
  });
}
