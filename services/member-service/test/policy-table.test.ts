// What makes the policy layer self-enforcing for this service. Four blocks:
//
//  1. ROUTE COVERAGE — the router's endpoint set and POLICY_TABLE's key set must match
//     exactly, in both directions. This is what turns "I added an endpoint and forgot the
//     table line" from a silent hole into a red build; the second case proves it by actually
//     adding an ungated route and showing both the test AND the runtime deny fire.
//  2. ROLE x ENDPOINT MATRIX — the allowed route set of every system role, frozen. Any
//     future table edit that loosens a permission shows up as an added line in the diff of
//     this file, so a reviewer sees "member can now write the roster" without reading the table.
//  3. INTERNAL at runtime — the marker really is required (and nothing else substitutes).
//  4. AUTHENTICATED at runtime — a session is required, zero keys suffice, AND the route is
//     genuinely self-scoped (the client cannot name the subject), which is the only condition
//     under which this rule form is correct rather than merely permissive.
//
// 1 and 2 go through @dub/policy-gate's own `allows` / `protectableRouteKeys`, i.e. the exact
// comparison the gate runs in production — never a test-local re-reading of the rules;
// 3 and 4 drive the real app end to end.
import { describe, it, expect } from "vitest";
import { allows, assertRouteCoverage, checkRouteCoverage, protectableRouteKeys } from "@dub/policy-gate";
import type { RouteRule } from "@dub/policy-gate";
import type { identity } from "@dub/types";
import { POLICY_TABLE } from "../src/policy-table";
import { createApp, makeDeps, fakeAuthz, call } from "./harness";

const buildApp = () => createApp(makeDeps());

describe("route coverage (POLICY_TABLE <-> router)", () => {
  it("every registered endpoint has exactly one rule, and no rule is orphaned", () => {
    expect(checkRouteCoverage(buildApp(), POLICY_TABLE)).toEqual({ ok: true, unlisted: [], orphaned: [] });
    expect(() => assertRouteCoverage(buildApp(), POLICY_TABLE)).not.toThrow();
  });

  it("catches a new endpoint added without a table entry, and denies it at runtime", async () => {
    const app = buildApp();
    // Exactly the mistake this layer exists to catch: a route shipped with no rule.
    app.get("/members/people/:id/audit", (c) => c.json({ leaked: true }));

    const result = checkRouteCoverage(app, POLICY_TABLE);
    expect(result.ok).toBe(false);
    expect(result.unlisted).toEqual(["GET /members/people/:id/audit"]);
    expect(() => assertRouteCoverage(app, POLICY_TABLE)).toThrow(/GET \/members\/people\/:id\/audit/);

    // Fail-closed, not fail-open: unreachable even for a caller holding every permission.
    const res = await call(app, "GET", "/members/people/member_1/audit");
    expect(res.status).toBe(403);
    expect(res.json.error.message).toMatch(/no policy rule/);
  });
});

// The member-service-relevant keys of each system role, per the identity seed and migrations
// that define them. Derived facts, not guesses:
//   • `admin` = every catalog key (identity-roster/src/seed.ts SYSTEM_ROLES `ALL_KEYS()`),
//     so it holds both tiers of both apps plus identity:read / identity:admin.
//   • `maintainer` / `organizer` / `member` all hold `identity:read` and NOT `identity:admin`
//     (seed.ts MAINTAINER_KEYS and the two withAppAccess bundles). computeAppAccessKeys then
//     derives, via APP_ACCESS_RULES (seed.ts:31-32): 運営メンバー view (read=identity:read, no
//     edit because write=identity:admin is absent) and 参加届 view (openToAll). Identical key
//     sets for this service, so the three rows are deliberately identical.
// The last three rows are not roles but the shapes the table has to get right:
//   • the delegated 統括 role of #526 — per-app keys only, no identity:* domain key at all.
//   • a 参加届 reviewer without 名簿 access (both apps have their own row in ロール管理).
//   • the legacy "domain keys but the app is 無効" shape, which used to write through the API.
const ROLE_KEYS: Record<string, identity.PermissionKey[]> = {
  admin: [
    "identity:read",
    "identity:admin",
    "app:admin:view",
    "app:admin:edit",
    "app:members:view",
    "app:members:edit",
    "members:roster_view",
    "members:roster_edit",
    "app:participation:view",
    "app:participation:edit",
    "app:hr:view",
    "app:hr:edit",
    "hr:read",
    "hr:write",
    "hr:admin",
    "app:sponsor:view",
    "app:sponsor:edit",
    "sponsor:read",
    "sponsor:write",
    "sponsor:admin",
    "app:goals:view",
    "app:goals:edit",
    "goals:read",
    "app:accounting:view",
    "app:accounting:edit",
    "accounting:read",
  ],
  maintainer: ["identity:read", "app:members:view", "members:roster_view", "app:participation:view"],
  organizer: ["identity:read", "app:members:view", "members:roster_view", "app:participation:view"],
  member: ["identity:read", "app:members:view", "members:roster_view", "app:participation:view"],
  "delegated-roster-editor": ["app:members:view", "app:members:edit", "members:roster_view", "members:roster_edit"],
  "participation-reviewer": ["identity:read", "app:participation:view", "app:participation:edit"],
  "disabled-tiers-with-legacy-identity-keys": ["identity:read", "identity:admin"],
  // 人事: 閲覧だけの面接官 / 段階を動かせるが参加確定はできない担当 / 人事アプリ無効で詳細キーだけ持つ形。
  "hr-viewer": ["app:hr:view", "hr:read"],
  "hr-recruiter": ["app:hr:view", "app:hr:edit", "hr:read", "hr:write"],
  "hr-keys-but-app-disabled": ["hr:read", "hr:write", "hr:admin"],
  // スポンサー: 閲覧だけ / 登録・編集はできるが削除できない担当 / アプリ無効で詳細キーだけ / 閲覧 (アプリ) だけで詳細キーなし。
  "sponsor-viewer": ["app:sponsor:view", "sponsor:read"],
  "sponsor-editor": ["app:sponsor:view", "app:sponsor:edit", "sponsor:read", "sponsor:write"],
  "sponsor-keys-but-app-disabled": ["sponsor:read", "sponsor:write", "sponsor:admin"],
  "sponsor-app-view-without-read": ["app:sponsor:view", "app:sponsor:edit"],
  // 目標管理: 閲覧だけ / 編集 / アプリ無効で goals:read だけ持つ形。
  "goals-viewer": ["app:goals:view", "goals:read"],
  "goals-editor": ["app:goals:view", "app:goals:edit", "goals:read"],
  "goals-read-but-app-disabled": ["goals:read"],
  // 会計: 閲覧だけ / 編集 / アプリ無効で accounting:read だけ持つ形。
  "accounting-viewer": ["app:accounting:view", "accounting:read"],
  "accounting-editor": ["app:accounting:view", "app:accounting:edit", "accounting:read"],
  "accounting-read-but-app-disabled": ["accounting:read"],
};

/**
 * The route keys an EXTERNAL caller holding `keys` may call, computed by the gate's own rule
 * comparison. `allows` (not `missingKeys`) is the right primitive here: it answers the
 * reachability question for every rule form, so an INTERNAL route correctly lands in no
 * role's set — permission keys never open one to a request arriving through api-gateway —
 * while AUTHENTICATED correctly lands in every set, including the empty one.
 */
function allowedRoutes(keys: identity.PermissionKey[]): string[] {
  return Object.entries(POLICY_TABLE)
    .filter(([, rule]) => allows(rule as RouteRule, keys))
    .map(([route]) => route)
    .sort();
}

// 運営メンバー (名簿): 閲覧 reads, 編集 writes.
const ROSTER_READS = [
  "GET /members/events/:eventId/staff",
  "GET /members/org-overview",
  "GET /members/overview",
  "GET /members/people/by-identity/:identityUserId",
  "GET /members/teams",
];
const ROSTER_WRITES = [
  "DELETE /members/events/:eventId/people/:personId",
  "DELETE /members/events/:eventId/teams/:teamId",
  "DELETE /members/people/:id",
  "DELETE /members/teams/:id",
  "PATCH /members/people/:id",
  "PATCH /members/people/:id/org",
  "PATCH /members/teams/:id",
  "POST /members/people",
  "POST /members/people/:id/identity-link",
  "POST /members/people/:id/profile-reminder",
  "POST /members/teams",
  "PUT /members/events/:eventId/people/:personId",
  "POST /members/events/:eventId/invitations",
  "PUT /members/events/:eventId/teams/:teamId",
];
// 参加届: 自分の届を出す (閲覧) / 他人の届を見る (閲覧 + identity:read) / 反映確定 (編集).
const PARTICIPATION_SUBMIT = ["POST /members/participation"];
const PARTICIPATION_ADMIN_READS = [
  "GET /members/participation",
  "GET /members/participation/:id/candidates",
];
const PARTICIPATION_RESOLVE = ["POST /members/participation/:id/resolve"];
// オンボーディング案内 (参加届アプリ): 読むのは 閲覧 / 公開ページを書き換える操作は 編集.
const ONBOARDING_READ = ["GET /members/onboarding"];
const ONBOARDING_WRITES = [
  "DELETE /members/onboarding/:id",
  "PATCH /members/onboarding/:id",
  "POST /members/onboarding",
  "POST /members/onboarding/reorder",
  "PUT /members/onboarding/meetings",
];
// 人事: 閲覧 (+hr:read) / 段階・メモ・チェック (編集 +hr:write) / 参加確定・削除 (編集 +hr:admin).
const HR_READS = [
  "GET /members/hr/applicants",
  "GET /members/hr/applicants/:id",
  "GET /members/hr/interview-form",
  "GET /members/hr/interview-form/responses",
  "GET /members/hr/interviews",
  "GET /members/hr/onboarding",
];
const HR_WRITES = [
  "DELETE /members/hr/interviews/slots/:id",
  "PATCH /members/hr/applicants/:id",
  "POST /members/hr/applicants",
  "POST /members/hr/applicants/:id/notes",
  "POST /members/hr/applicants/:id/stage",
  "POST /members/hr/interview-form/responses",
  "POST /members/hr/interviews/invites/:id/send",
  "POST /members/hr/interviews/slots",
  "POST /members/hr/interviews/slots/delete",
  "POST /members/hr/interviews/slots/:id/release",
  "PUT /members/hr/interview-form",
  "PUT /members/hr/interviews/settings",
  "PUT /members/hr/onboarding/:memberId/items/:itemId",
];
const HR_ADMIN = ["DELETE /members/hr/applicants/:id", "POST /members/hr/applicants/:id/join"];
// スポンサー: 閲覧 (+sponsor:read・写真含む) / 登録・編集・写真 (編集 +sponsor:write) / 削除 (編集 +sponsor:admin).
const SPONSOR_READS = [
  "GET /members/sponsor/cards",
  "GET /members/sponsor/cards/:id",
  "GET /members/sponsor/cards/:id/image",
  "GET /members/sponsor/goals",
  "GET /members/sponsor/leads",
  "GET /members/sponsor/leads/:id",
  "GET /members/sponsor/leads/:id/activity",
];
const SPONSOR_WRITES = [
  "PATCH /members/sponsor/cards/:id",
  "PATCH /members/sponsor/leads/:id",
  "POST /members/sponsor/cards",
  "POST /members/sponsor/leads",
  "POST /members/sponsor/leads/import",
  "POST /members/sponsor/leads/:id/contact-emails",
  "PUT /members/sponsor/cards/:id/image",
];
const SPONSOR_ADMIN = ["DELETE /members/sponsor/cards/:id", "DELETE /members/sponsor/leads/:id", "POST /members/sponsor/leads/mail-backfill"];
// 目標管理: 閲覧 (+goals:read) / 編集。
const GOALS_READS = ["GET /members/goals", "GET /members/goals/week"];
const GOALS_WRITES = ["DELETE /members/goals/:teamId/:month", "PUT /members/goals/:teamId/:month"];
// 会計: 閲覧 (+accounting:read) / 編集。
const ACCOUNTING_READS = ["GET /members/accounting/issuer", "GET /members/accounting/privacy-policy"];
const ACCOUNTING_WRITES = ["PUT /members/accounting/issuer", "PUT /members/accounting/privacy-policy"];
// チーム・役職ロールの一括付与: ロール管理と同格 (管理 編集 + identity:admin)。
const ROLE_SYNC_ADMIN = ["POST /members/role-sync/backfill"];
// Self-scoped, no key — every signed-in caller, by design (チームメンション).
const SELF = ["GET /members/me/mention-teams"];
// Not reachable by ANY role: INTERNAL is a different axis from permissions entirely.
const INTERNAL_ROUTES = [
  "GET /health",
  "GET /members/internal/accounting/issuer",
  "GET /members/internal/accounting/privacy-policy",
  "GET /members/internal/hr/interview-form",
  "GET /members/internal/managed-mailboxes",
  "GET /members/internal/me/participation",
  "GET /members/internal/onboarding",
  "GET /members/internal/participation/:id/onboard-target",
  "GET /members/internal/team-members",
  "GET /members/internal/team-names",
  "POST /members/internal/google-emails",
  "POST /members/internal/hr/applicants/:id/interview-result/claim",
  "POST /members/internal/hr/applicants/:id/interview-result/complete",
  "POST /members/internal/hr/applicants/:id/interview-result/link",
  "POST /members/internal/hr/applicants/:id/interview-result/release",
  "POST /members/internal/hr/interview-booking/book",
  "POST /members/internal/hr/interview-booking/view",
  "POST /members/internal/hr/interview-form",
  "POST /members/internal/sponsor/mail-activity",
  "POST /members/internal/me/participation",
  "POST /members/internal/participation",
  "POST /members/internal/participation/:id/onboard-link",
];
// The whole external surface — what a caller can reach through api-gateway at most.
const FULL = [
  ...ROSTER_READS,
  ...ROSTER_WRITES,
  ...PARTICIPATION_SUBMIT,
  ...PARTICIPATION_ADMIN_READS,
  ...PARTICIPATION_RESOLVE,
  ...ONBOARDING_READ,
  ...ONBOARDING_WRITES,
  ...HR_READS,
  ...HR_WRITES,
  ...HR_ADMIN,
  ...SPONSOR_READS,
  ...SPONSOR_WRITES,
  ...SPONSOR_ADMIN, ...GOALS_READS, ...GOALS_WRITES, ...ACCOUNTING_READS, ...ACCOUNTING_WRITES,
  ...ROLE_SYNC_ADMIN,
  ...SELF,
].sort();

describe("role x endpoint matrix (frozen)", () => {
  // Loosening a rule adds a route to one of these arrays — a visible diff in review.
  const EXPECTED: Record<keyof typeof ROLE_KEYS, string[]> = {
    admin: FULL,
    // 名簿は読めるが書けない / 参加届は出せて一覧も見られるが反映確定はできない。
    maintainer: [...ROSTER_READS, ...PARTICIPATION_SUBMIT, ...PARTICIPATION_ADMIN_READS, ...ONBOARDING_READ, ...SELF].sort(),
    organizer: [...ROSTER_READS, ...PARTICIPATION_SUBMIT, ...PARTICIPATION_ADMIN_READS, ...ONBOARDING_READ, ...SELF].sort(),
    member: [...ROSTER_READS, ...PARTICIPATION_SUBMIT, ...PARTICIPATION_ADMIN_READS, ...ONBOARDING_READ, ...SELF].sort(),
    // #526: 名簿の委譲は identity:* を一切持たずに成立する。参加届 は別アプリなので届かない。
    "delegated-roster-editor": [...ROSTER_READS, ...ROSTER_WRITES, ...SELF].sort(),
    // 逆向きの非対称: 参加届の審査者は名簿 CRUD に届かない。
    "participation-reviewer": [
      ...PARTICIPATION_SUBMIT,
      ...PARTICIPATION_ADMIN_READS,
      ...PARTICIPATION_RESOLVE,
      ...ONBOARDING_READ,
      ...ONBOARDING_WRITES,
      ...SELF,
    ].sort(),
    // 両アプリ 無効 + レガシーなドメインキー: 表以前は identity:admin で書けていた形。
    "disabled-tiers-with-legacy-identity-keys": [...SELF].sort(),
    "hr-viewer": [...HR_READS, ...SELF].sort(),
    "hr-recruiter": [...HR_READS, ...HR_WRITES, ...SELF].sort(),
    // 人事アプリが無効なら詳細キーだけでは何も触れない (ロール管理の 無効 が本当に効く)。
    "hr-keys-but-app-disabled": [...SELF].sort(),
    "sponsor-viewer": [...SPONSOR_READS, ...SELF].sort(),
    // 削除 (sponsor:admin) だけは届かない。
    "sponsor-editor": [...SPONSOR_READS, ...SPONSOR_WRITES, ...SELF].sort(),
    // スポンサーアプリが無効なら詳細キーだけでは何も触れない。
    "sponsor-keys-but-app-disabled": [...SELF].sort(),
    // 逆に アプリの 閲覧/編集 だけで詳細キーが無ければ名刺 (社外の個人情報) は見えない。
    "sponsor-app-view-without-read": [...SELF].sort(),
    "goals-viewer": [...GOALS_READS, ...SELF].sort(),
    "goals-editor": [...GOALS_READS, ...GOALS_WRITES, ...SELF].sort(),
    // 詳細キーだけではアプリが無効のまま。
    "goals-read-but-app-disabled": [...SELF].sort(),
    "accounting-viewer": [...ACCOUNTING_READS, ...SELF].sort(),
    "accounting-editor": [...ACCOUNTING_READS, ...ACCOUNTING_WRITES, ...SELF].sort(),
    // 詳細キーだけではアプリが無効のまま。
    "accounting-read-but-app-disabled": [...SELF].sort(),
  };

  it("matches the committed matrix for every role", () => {
    const actual = Object.fromEntries(
      Object.entries(ROLE_KEYS).map(([role, keys]) => [role, allowedRoutes(keys)]),
    );
    expect(actual).toEqual(EXPECTED);
  });

  it("the matrix covers the whole table (no route omitted from the snapshot)", () => {
    const everyRoute = [...INTERNAL_ROUTES, ...FULL].sort();
    expect(everyRoute).toEqual(Object.keys(POLICY_TABLE).sort());
    expect(everyRoute).toEqual(protectableRouteKeys(buildApp()).sort());
  });

  it("role backfill needs BOTH the 管理 編集 tier and identity:admin (a 名簿編集者 cannot run it)", () => {
    expect(allowedRoutes(["app:admin:edit", "app:admin:view"])).not.toContain(ROLE_SYNC_ADMIN[0]);
    expect(allowedRoutes(["identity:admin", "app:members:edit", "app:members:view"])).not.toContain(ROLE_SYNC_ADMIN[0]);
    expect(allowedRoutes(["identity:admin", "app:admin:edit", "app:admin:view"])).toContain(ROLE_SYNC_ADMIN[0]);
  });

  it("a caller holding nothing reaches only the self-scoped route (there is no PUBLIC one)", () => {
    expect(allowedRoutes([])).toEqual(SELF);
  });

  it("no role, however privileged, reaches an INTERNAL route from outside", () => {
    const everyKey = [...new Set(Object.values(ROLE_KEYS).flat())];
    for (const route of INTERNAL_ROUTES) expect(allowedRoutes(everyKey)).not.toContain(route);
  });

  it("the two apps do not leak into each other (no cross-app escalation)", () => {
    const roster = allowedRoutes(ROLE_KEYS["delegated-roster-editor"]!);
    for (const route of [
      ...PARTICIPATION_SUBMIT,
      ...PARTICIPATION_ADMIN_READS,
      ...PARTICIPATION_RESOLVE,
      ...ONBOARDING_READ,
      ...ONBOARDING_WRITES,
    ]) {
      expect(roster).not.toContain(route);
    }
    const reviewer = allowedRoutes(ROLE_KEYS["participation-reviewer"]!);
    for (const route of [...ROSTER_READS, ...ROSTER_WRITES]) expect(reviewer).not.toContain(route);
  });
});

// The non-key rule forms at runtime, end to end through the real app.
describe("INTERNAL and AUTHENTICATED at runtime", () => {
  it("the liveness probe passes with the marker and 403s without it", async () => {
    const app = buildApp();
    const probe = await call(app, "GET", "/health", { userId: null, internal: true });
    expect(probe.status).toBe(200);
    const outside = await call(app, "GET", "/health", { userId: null });
    expect(outside.status).toBe(403);
    expect(outside.json.error.details.reason).toBe("internal_only");
  });

  it("an authenticated caller holding NOTHING still reads their own mention teams", async () => {
    // AUTHENTICATED: authn only, zero identity subrequests. The granter is never consulted.
    const app = createApp(makeDeps({ authz: async () => [] }));
    const res = await call(app, "GET", "/members/me/mention-teams", { userId: "usr_plain" });
    expect(res.status).toBe(200);
    expect(res.json.myTeamIds).toEqual([]);
  });

  it("...but an UNauthenticated one does not (AUTHENTICATED is not PUBLIC)", async () => {
    const res = await call(buildApp(), "GET", "/members/me/mention-teams", { userId: null });
    expect(res.status).toBe(401);
  });

  // The precondition that makes AUTHENTICATED legitimate here rather than merely permissive
  // (rule.ts: "the client cannot name the subject"). If a key-less caller could name someone
  // else, this route would need keys — so pin that it cannot, not just that it is open.
  it("the self-scoped route cannot be pointed at another user (the subject is the session)", async () => {
    const deps = makeDeps();
    const seeder = createApp(deps);
    const hq = await call(seeder, "POST", "/members/teams", { body: { name: "統括チーム" } });
    const corp = await call(seeder, "POST", "/members/teams", { body: { name: "法人チーム" } });
    const link = async (name: string, teamId: string, identityUserId: string) => {
      const m = await call(seeder, "POST", "/members/people", { body: { name, status: "added", teamIds: [teamId] } });
      await call(seeder, "POST", `/members/people/${m.json.id}/identity-link`, {
        body: { identityUserId, version: m.json.version },
      });
    };
    await link("自分", hq.json.id, "usr_self");
    await link("他人", corp.json.id, "usr_other");

    // Same repo, but a caller holding no key at all — the AUTHENTICATED shape.
    const app = createApp({ ...deps, authz: fakeAuthz(new Set<identity.PermissionKey>()) });
    // Every way a client could try to name a subject: path has no segment to use, so these
    // are the query/body shapes rule.ts calls out. All are ignored by the handler.
    for (const q of ["", "?userId=usr_other", "?identityUserId=usr_other", "?teamIds=" + corp.json.id]) {
      const res = await call(app, "GET", `/members/me/mention-teams${q}`, { userId: "usr_self" });
      expect(res.status).toBe(200);
      expect(res.json.myTeamIds).toEqual([hq.json.id]); // 自分の所属だけ。他人の所属は漏れない
    }
    // ...and the response carries no roster row of anyone — only team metadata.
    const res = await call(app, "GET", "/members/me/mention-teams", { userId: "usr_self" });
    expect(Object.keys(res.json).sort()).toEqual(["myTeamIds", "teams"]);
    expect(JSON.stringify(res.json)).not.toContain("他人");
  });
});
