// The two tests that make the policy layer self-enforcing for this service.
//
//  1. ROUTE COVERAGE — the router's endpoint set and POLICY_TABLE's key set must match
//     exactly, in both directions. This is what turns "I added an endpoint and forgot the
//     table line" from a silent hole into a red build; the second case proves it by actually
//     adding an ungated route and showing both the test AND the runtime deny fire.
//  2. ROLE x ENDPOINT MATRIX — the allowed route set of every system role, frozen. Any
//     future table edit that loosens a permission shows up as an added line in the diff of
//     this file, so a reviewer sees "member can now write" without reading the table.
//
// Both go through @dub/policy-gate's own `allows` / `protectableRouteKeys`, i.e. the exact
// comparison the gate runs in production — never a test-local re-reading of the rules.
import { describe, it, expect } from "vitest";
import { allows, assertRouteCoverage, checkRouteCoverage, protectableRouteKeys } from "@dub/policy-gate";
import type { identity } from "@dub/types";
import type { RouteRule } from "@dub/policy-gate";
import { createApp } from "../src/app";
import { POLICY_TABLE } from "../src/policy-table";
import { createDriveShareService } from "../src/service";
import { createMockDriveShareClient } from "../src/mock-client";
import { allowAll, AUTHED, buildRoleGrants, fakeRoster, stubGoogleAccount, buildMeetings, buildAttendance, buildGoogleLink } from "./helpers";
import type { PermissionGranter } from "@dub/policy-gate";

function buildApp(authz: PermissionGranter = allowAll) {
  const client = createMockDriveShareClient();
  const service = createDriveShareService({ client, config: { listPageSize: 50 } });
  const { service: roleGrants } = buildRoleGrants({
    drive: client,
    roster: fakeRoster({ role_sys_member: ["staff-a@example.com"] }, { role_sys_member: "member" }),
  });
  return createApp({ service, roleGrants, authz, googleAccount: stubGoogleAccount(), meetings: async () => buildMeetings().service, attendance: () => buildAttendance().service, googleLink: () => buildGoogleLink().service });
}

describe("route coverage (POLICY_TABLE <-> router)", () => {
  it("every registered endpoint has exactly one rule, and no rule is orphaned", () => {
    expect(checkRouteCoverage(buildApp(), POLICY_TABLE)).toEqual({ ok: true, unlisted: [], orphaned: [] });
    expect(() => assertRouteCoverage(buildApp(), POLICY_TABLE)).not.toThrow();
  });

  it("catches a new endpoint added without a table entry, and denies it at runtime", async () => {
    const app = buildApp();
    // Exactly the mistake this layer exists to catch: a route shipped with no rule.
    app.get("/driveshare/files/:id/audit", (c) => c.json({ leaked: true }));

    const result = checkRouteCoverage(app, POLICY_TABLE);
    expect(result.ok).toBe(false);
    expect(result.unlisted).toEqual(["GET /driveshare/files/:id/audit"]);
    expect(() => assertRouteCoverage(app, POLICY_TABLE)).toThrow(/GET \/driveshare\/files\/:id\/audit/);

    // Fail-closed, not fail-open: unreachable even for a caller holding every permission.
    const res = await app.request("/driveshare/files/fld_root/audit", { headers: AUTHED });
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/no policy rule/);
  });
});

// Drive-relevant grants of each system role, per the identity migrations that define them:
//   0002 (domain keys: maintainer gets drive:read/write), 0005 (admin gets drive:read/write),
//   0008 (per-app tier: admin/maintainer 編集, organizer/member 閲覧),
//   0017 (Drive共有 の「設定」: only the system admin role gets settings_view + settings_edit),
//   0019 (カレンダー > ミーティング: only the system admin role gets meetings_view + meetings_edit).
// The last two rows are not roles but the two legacy shapes the table was written to fix.
const ROLE_KEYS: Record<string, identity.PermissionKey[]> = {
  admin: [
    "app:driveshare:view", "app:driveshare:edit", "drive:read", "drive:write", "identity:admin", "drive:settings_view", "drive:settings_edit",
    "app:calendar:view", "app:calendar:edit", "calendar:meetings_view", "calendar:meetings_own", "calendar:meetings_edit",
    "app:hr:view", "app:hr:edit", "hr:read", "hr:write", "hr:admin",
    "app:teirei:view", "app:teirei:edit",
  ],
  maintainer: ["app:driveshare:view", "app:driveshare:edit", "drive:read", "drive:write"],
  organizer: ["app:driveshare:view"],
  member: ["app:driveshare:view"],
  // Drive共有 = 無効 in ロール管理, but the role still carries the legacy domain keys. Before
  // the gate this wrote through the API anyway; the tier now denies it outright.
  "disabled-tier-with-legacy-drive-keys": ["drive:read", "drive:write"],
  // Drive共有 = 閲覧 holding a legacy drive:write. Reads only — the tier is authoritative.
  "view-tier-with-legacy-write-key": ["app:driveshare:view", "drive:read", "drive:write"],
  // 「設定」 = 閲覧 in ロール管理 > Drive共有 > 詳細設定: reads the account list, changes nothing.
  "settings-view": ["app:driveshare:view", "app:driveshare:edit", "drive:read", "drive:write", "drive:settings_view"],
  // 「設定」 = 編集 on a 閲覧-only app: the app tier caps it at 閲覧.
  "settings-edit-on-view-tier": ["app:driveshare:view", "drive:read", "drive:settings_view", "drive:settings_edit"],
  // identity:admin alone does not open the settings (0017 grants the keys to role_sys_admin only).
  "identity-admin-without-settings-keys": ["app:driveshare:view", "app:driveshare:edit", "drive:read", "drive:write", "identity:admin"],
  // カレンダー at 編集 alone does not open ミーティング (0019 grants its keys to role_sys_admin only).
  "calendar-editor-without-meeting-keys": ["app:calendar:view", "app:calendar:edit"],
  // ミーティング「見る」 only.
  "meetings-view": ["app:calendar:view", "app:calendar:edit", "calendar:meetings_view"],
  // ミーティング「設定」 on a 閲覧-only カレンダー: the app tier caps it at reading.
  "meetings-edit-on-view-tier": ["app:calendar:view", "calendar:meetings_view", "calendar:meetings_edit"],
  // Full ミーティング without any Drive共有 key: meetings never open Drive.
  "meetings-editor": ["app:calendar:view", "app:calendar:edit", "calendar:meetings_view", "calendar:meetings_own", "calendar:meetings_edit"],
  // member after identity/0044: カレンダー 閲覧 + ミーティング「見る」「自分の」. NOT 編集 (= 予定を足せる鍵), NOT meetings_edit.
  "member-own-meetings": ["app:calendar:view", "calendar:meetings_view", "calendar:meetings_own"],
  // 「自分の」 alone (a hand-built role): the gate needs 閲覧 + meetings_own, nothing else. Reads need meetings_view.
  "own-without-view-key": ["app:calendar:view", "calendar:meetings_own"],
  // meetings_edit 持ち (ミーティング「設定」) on a 閲覧-only カレンダー、 own つき: 自分の分だけ書ける (全体の同期は編集が要る)。
  "meetings-edit-and-own-on-view-tier": ["app:calendar:view", "calendar:meetings_view", "calendar:meetings_own", "calendar:meetings_edit"],
  // 人事 at 閲覧 (hr:read): sees the 定例 attendance report, cannot correct it.
  "hr-viewer": ["app:hr:view", "hr:read"],
  // 人事 at 編集 (identity/0025 gives role_sys_admin these; others opt in).
  "hr-editor": ["app:hr:view", "app:hr:edit", "hr:read", "hr:write"],
  // 定例 Meeting at 閲覧 (member 公開後の形・T-1232): calendar:meetings_view は要らない。teirei の一覧だけ。
  // GET /meetings・attendees (参加者アドレス) は meetings_view のままなので開かない。
  "teirei-viewer-without-meetings": ["app:teirei:view"],
  // 定例 Meeting at 閲覧 + ミーティング「見る」: teirei の一覧だけ (app:calendar:view が無いので GET /meetings は開かない)。
  "teirei-viewer": ["app:teirei:view", "calendar:meetings_view"],
  // 定例 Meeting at 編集 (運営: organizer・maintainer に 0044 で付く): meetings_view なしで書ける。
  "teirei-editor-without-meetings": ["app:teirei:view", "app:teirei:edit"],
};

/**
 * The route keys an EXTERNAL caller holding `keys` may call, computed by the gate's own rule
 * comparison. `allows` (not `missingKeys`) is the right primitive here: it answers the
 * reachability question for every rule form, so an internal-only route (`INTERNAL` or
 * `internalWithKeys`) correctly lands in no role's set — permission keys never open one to a
 * request arriving through api-gateway.
 */
function allowedRoutes(keys: identity.PermissionKey[]): string[] {
  return Object.entries(POLICY_TABLE)
    .filter(([, rule]) => allows(rule as RouteRule, keys))
    .map(([route]) => route)
    .sort();
}

const READS = [
  "GET /driveshare/files",
  "GET /driveshare/files/:id/drift",
  "GET /driveshare/files/:id/permissions",
  "GET /driveshare/files/:id/role-grants",
  "GET /driveshare/role-grants",
];
const WRITES = [
  "DELETE /driveshare/files/:id/permissions/:permId",
  "DELETE /driveshare/files/:id/role-grants/:roleId",
  "PATCH /driveshare/files/:id/permissions/:permId",
  "POST /driveshare/files/:id/permissions",
  "POST /driveshare/files/:id/role-grants",
  "POST /driveshare/files/:id/role-grants/:roleId/reapply",
  "PUT /driveshare/files/:id/link",
];
// Drive共有 の「設定」 (the Google accounts the service acts as): its own 閲覧 / 編集.
const SETTINGS_READ = ["GET /driveshare/google-account"];
const SETTINGS_WRITE = [
  "DELETE /driveshare/google-account/accounts/:id",
  "POST /driveshare/google-account/active",
  "POST /driveshare/google-account/callback",
  "POST /driveshare/google-account/connect",
  // The role-grant backfill touches every grant of the org: admin-only like the account settings.
  "POST /driveshare/role-grants/reconcile",
];
// カレンダー > ミーティング.
const MEETINGS_READ = ["GET /meetings", "GET /meetings/:id/attendees", "GET /meetings/targets"];
// 自分のミーティング (calendar:meetings_own): 作成・変更・削除・1件の再同期。誰のものかは handler が見る (MeetingsActor)。
const MEETINGS_OWN_WRITE = ["DELETE /meetings/:id", "PATCH /meetings/:id", "POST /meetings", "POST /meetings/:id/sync"];
// 全員の同期は meetings_edit (+ カレンダー 編集) のまま。
const MEETINGS_SYNC_ALL = ["POST /meetings/sync"];
const MEETINGS_WRITE = [...MEETINGS_OWN_WRITE, ...MEETINGS_SYNC_ALL];
// 定例の出席: the caller's own join + their own 定例 list (AUTHENTICATED; join asserts target membership).
const SELF = ["GET /meetings/:id/minutes", "GET /meetings/me/regulars", "POST /meetings/:id/join", "POST /meetings/me/google-link/callback", "POST /meetings/me/google-link/start"];
// 定例の出席 report / corrections (人事).
const ATTENDANCE_READ = ["GET /meetings/attendance"];
const ATTENDANCE_WRITE = [
  "DELETE /meetings/attendance/links/:googleUserId",
  "POST /meetings/attendance/ingest",
  "PUT /meetings/:id/attendance/:date/:userId",
  "PUT /meetings/attendance/links/:googleUserId",
  "PUT /meetings/attendance/settings",
];
const TEIREI_READ = ["GET /meetings/teirei", "GET /meetings/teirei/:meetingId/agenda/:date"];
const TEIREI_WRITE = [
  "DELETE /meetings/teirei/:meetingId/docs/:date/:kind",
  "POST /meetings/teirei/:meetingId/docs/:date/:kind",
  "PUT /meetings/teirei/:meetingId/docs/:date/:kind",
  "PUT /meetings/teirei/:meetingId/agenda/:date",
  "PUT /meetings/teirei/:meetingId/settings",
];
// Not reachable by ANY role: INTERNAL is a different axis from permissions entirely.
const INTERNAL_ROUTES = ["GET /internal/health", "POST /internal/role-membership", "POST /internal/role-membership-async"];
// The whole external surface — what a caller can reach through api-gateway at most.
const FULL = [...READS, ...WRITES, ...SETTINGS_READ, ...SETTINGS_WRITE, ...MEETINGS_READ, ...MEETINGS_WRITE, ...SELF, ...ATTENDANCE_READ, ...ATTENDANCE_WRITE, ...TEIREI_READ, ...TEIREI_WRITE].sort();
const OPERATOR = [...READS, ...WRITES, ...SELF].sort();
const READ_ONLY = [...READS, ...SELF].sort();
/** Every signed-in caller reaches the self routes and nothing else. */
const NONE: string[] = [...SELF].sort();

describe("role x endpoint matrix (frozen)", () => {
  // Loosening a rule adds a route to one of these arrays — a visible diff in review.
  const EXPECTED: Record<keyof typeof ROLE_KEYS, string[]> = {
    admin: FULL,
    maintainer: OPERATOR,
    organizer: NONE,
    member: NONE,
    "disabled-tier-with-legacy-drive-keys": NONE,
    "view-tier-with-legacy-write-key": READ_ONLY,
    "settings-view": [...OPERATOR, ...SETTINGS_READ].sort(),
    "settings-edit-on-view-tier": [...READ_ONLY, ...SETTINGS_READ].sort(),
    "identity-admin-without-settings-keys": OPERATOR,
    "calendar-editor-without-meeting-keys": NONE,
    "meetings-view": [...NONE, ...MEETINGS_READ].sort(),
    "meetings-edit-on-view-tier": [...NONE, ...MEETINGS_READ].sort(),
    "meetings-editor": [...NONE, ...MEETINGS_READ, ...MEETINGS_WRITE].sort(),
    "member-own-meetings": [...NONE, ...MEETINGS_READ, ...MEETINGS_OWN_WRITE].sort(),
    "own-without-view-key": [...NONE, ...MEETINGS_OWN_WRITE].sort(),
    "meetings-edit-and-own-on-view-tier": [...NONE, ...MEETINGS_READ, ...MEETINGS_OWN_WRITE].sort(),
    "hr-viewer": [...NONE, ...ATTENDANCE_READ].sort(),
    "hr-editor": [...NONE, ...ATTENDANCE_READ, ...ATTENDANCE_WRITE].sort(),
    "teirei-viewer-without-meetings": [...NONE, ...TEIREI_READ].sort(),
    "teirei-viewer": [...NONE, ...TEIREI_READ].sort(),
    "teirei-editor-without-meetings": [...NONE, ...TEIREI_READ, ...TEIREI_WRITE].sort(),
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

  it("a caller holding nothing reaches only the self routes — there is no public route here", () => {
    expect(allowedRoutes([])).toEqual(NONE);
  });

  it("no role, however privileged, reaches an INTERNAL route from outside", () => {
    const everyKey = [...new Set(Object.values(ROLE_KEYS).flat())];
    for (const route of INTERNAL_ROUTES) expect(allowedRoutes(everyKey)).not.toContain(route);
  });
});

// The INTERNAL rule at runtime, end to end through the real app: a Service-Binding probe
// (app-health-monitor sends exactly these headers) passes; the same request without the
// marker — i.e. anything that could arrive from outside, since api-gateway strips every
// inbound x-dub-* — is refused.
describe("GET /internal/health (INTERNAL)", () => {
  const S2S = { "x-dub-internal": "1" };

  it("answers a service-to-service probe carrying x-dub-internal", async () => {
    const res = await buildApp().request("/internal/health", { headers: S2S });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: "drive-share-service" });
  });

  it("403s without the marker, even for an authenticated caller holding everything", async () => {
    const res = await buildApp().request("/internal/health", { headers: AUTHED });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe(
      "internal_only",
    );
  });
});
