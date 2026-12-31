// Composition for カレンダー > ミーティング, shared by the Worker entry (per request) and the
// MeetingSyncDO alarm (system actor). The Google account is the one Drive共有 uses
// (resolveDriveCredentials), and the calendar client follows the Drive client's choice: mock
// when Drive is mocked (DRIVESHARE_MOCK or nothing connected), failing when the account is
// unusable, real otherwise.
import { createDbClient, newId, nowIso } from "@dub/db";
import { common } from "@dub/types";
import { createMockCalendarClient, createMockCalendarState } from "./calendar-mock-client";
import { createGoogleCallRecorder } from "./google/api-usage";
import { createGoogleCalendarClient, type CalendarClient } from "./google/calendar-client";
import { createTokenProvider, isInvalidGrant } from "./google/token";
import { importTokenKey } from "./google/crypto";
import { createD1GoogleAccountStore } from "./google-account-store";
import { CALENDAR_SCOPE, MEET_RECORDS_SCOPE, MEET_SCOPE, reconnectRequired, resolveDriveCredentials, type ResolvedCredentials } from "./google-account";
import { createEmptyMeetRecordsClient, createGoogleMeetRecordsClient } from "./google/meet-records-client";
import { runMeetIngest, type IngestResult } from "./meet-ingest";
import { runMinutesIngest, type MinutesIngestResult } from "./meet-minutes";
import { createD1MinutesStore } from "./minutes-store";
import { createGoogleDocsClient, createMockDocsClient } from "./docs-client";
import { createGoogleLinkService, type GoogleLinkService } from "./google-link";
import { createMemberDirectory } from "./member-directory";
import { createD1MeetingStore } from "./meetings-store";
import { createD1AttendanceStore } from "./attendance-store";
import { createAttendanceService, type AttendanceService, type MeetRecordsAccess } from "./attendance-service";
import { createRemoteSyncState, type MeetingSyncState } from "./meeting-sync-state";
import { createOutboxMeetingNotifier } from "./meeting-notify";
import { createMeetingsService, type MeetingAccount, type MeetingsService } from "./meetings-service";
import { createIdentityRoleMembership } from "./role-membership";
import { createGoogleDriveShareClient } from "./google/client";
import { createD1RoleGrantStore } from "./role-grants-store";
import { createRoleGrantsService, type RoleGrantsService, type RoleSyncResult, type RoleSyncResume } from "./role-grants-service";
import { createRoleFollowService, type RoleFollowService } from "./role-follow";
import { createMockDriveShareClient } from "./mock-client";
import { SECRET_ACCOUNT_ID } from "./types";
import { mockForced, type Env } from "./env";

/** Per isolate, so a mocked deployment keeps its calendars between requests. */
const mockCalendarState = createMockCalendarState();
/** Per isolate: Meet links already confirmed open, so the sync checks each one once. */
const openedMeets = new Set<string>();

export const MOCK_ACCOUNT_ID = "mock";

function failingCalendar(): CalendarClient {
  const fail = async (): Promise<never> => {
    throw reconnectRequired();
  };
  return {
    createCalendar: fail,
    listAcl: fail,
    insertAcl: fail,
    deleteAcl: fail,
    insertEvent: fail,
    getEvent: fail,
    patchEvent: fail,
    deleteEvent: fail,
    openMeet: fail,
  };
}

export async function resolveMeetingAccount(env: Env, resolved: ResolvedCredentials, fetchImpl?: typeof fetch): Promise<MeetingAccount> {
  if (mockForced(env) || resolved.source === "none") {
    return { accountId: MOCK_ACCOUNT_ID, email: null, calendarReady: true, meetReady: true, calendar: createMockCalendarClient(mockCalendarState) };
  }
  if (resolved.source === "unusable") {
    return { accountId: resolved.row.id, email: resolved.row.email, calendarReady: false, meetReady: false, calendar: failingCalendar() };
  }
  const token = createTokenProvider({ credentials: resolved.credentials, ...(fetchImpl ? { fetchImpl } : {}) });
  let calendarReady = true;
  let meetReady = true;
  try {
    const scopes = await token.grantedScopes();
    // Google reports the granted scopes on refresh; unknown (null) is given the benefit of the doubt.
    calendarReady = scopes === null || scopes.includes(CALENDAR_SCOPE);
    meetReady = scopes === null || scopes.includes(MEET_SCOPE);
  } catch (err) {
    // A revoked grant needs the same reconnect; a network blip is not the account's fault.
    calendarReady = !isInvalidGrant(err);
    meetReady = calendarReady;
  }
  return {
    accountId: resolved.source === "connected" ? resolved.row.id : SECRET_ACCOUNT_ID,
    email: resolved.source === "connected" ? resolved.row.email : null,
    calendarReady,
    meetReady,
    calendar: createGoogleCalendarClient({ token, recordCall: createGoogleCallRecorder(env.DB), ...(fetchImpl ? { fetchImpl } : {}) }),
  };
}

const meetingSyncStub = (ns: NonNullable<Env["MEETING_SYNC"]>) => ns.get(ns.idFromName(`meetings:${common.DUB_DEFAULT_ORG_ID}`));

/** Make sure the MeetingSyncDO alarm is scheduled (hourly), or due within `soonMs`
 *  (no binding = no-op). */
export async function kickMeetingSync(env: Env, soonMs?: number): Promise<void> {
  if (!env.MEETING_SYNC) return;
  await meetingSyncStub(env.MEETING_SYNC).fetch("https://meeting-sync/kick", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(soonMs === undefined ? {} : { soonMs }),
  });
}

export async function buildMeetingsService(
  env: Env,
  ctx: { requestId: string; userId?: string },
  opts: { system?: boolean; googleBudget?: number; syncTimeLimitMs?: number; background?: (work: Promise<unknown>) => void; syncState?: MeetingSyncState } = {},
): Promise<MeetingsService> {
  const orgId = common.DUB_DEFAULT_ORG_ID;
  const accountStore = createD1GoogleAccountStore(createDbClient(env.DB, { namespace: "driveshare", requestId: ctx.requestId }));
  const key = await importTokenKey(env.DRIVESHARE_TOKEN_ENC_KEY);
  let account: Promise<MeetingAccount> | null = null;
  const reqCtx = { requestId: ctx.requestId, ...(ctx.userId ? { userId: ctx.userId } : {}) };
  const ns = env.MEETING_SYNC;
  const syncState = opts.syncState ?? (ns ? createRemoteSyncState((path, init) => meetingSyncStub(ns).fetch(`https://meeting-sync${path}`, init as never) as unknown as Promise<Response>) : undefined);
  return createMeetingsService({
    store: createD1MeetingStore(createDbClient(env.DB, { namespace: "driveshare", requestId: ctx.requestId })),
    attendance: createD1AttendanceStore(createDbClient(env.DB, { namespace: "driveshare", requestId: ctx.requestId })),
    roster: createIdentityRoleMembership(env.SVC_IDENTITY, reqCtx),
    directory: createMemberDirectory(env.SVC_MEMBER, reqCtx),
    account: () => (account ??= resolveDriveCredentials({ env, store: accountStore, orgId, key }).then((r) => resolveMeetingAccount(env, r))),
    orgId,
    now: nowIso,
    newId: () => newId("dsm"),
    openedMeets,
    requestId: ctx.requestId,
    // 受信箱・push への通知 (freeq_outbox → freeq-drain → notification)。新しい binding は要らない。
    notifier: createOutboxMeetingNotifier(env.DB),
    // The alarm reschedules itself; only request-path writes kick it.
    ...(opts.system ? {} : { kick: (soonMs?: number) => kickMeetingSync(env, soonMs) }),
    ...(opts.googleBudget ? { googleBudget: opts.googleBudget } : {}),
    ...(opts.syncTimeLimitMs ? { syncTimeLimitMs: opts.syncTimeLimitMs } : {}),
    ...(opts.background ? { background: opts.background } : {}),
    ...(syncState ? { syncState } : {}),
  });
}

/** The Meet records client over the same account Drive / meetings use. Mock or nothing connected =
 *  an always-empty client (ready, so the UI shows no reconnect warning in local / demo runs). */
export async function resolveMeetRecords(env: Env, resolved: ResolvedCredentials, fetchImpl?: typeof fetch): Promise<MeetRecordsAccess> {
  if (mockForced(env) || resolved.source === "none") return { ready: true, client: createEmptyMeetRecordsClient() };
  if (resolved.source === "unusable") return { ready: false, client: createEmptyMeetRecordsClient() };
  const token = createTokenProvider({ credentials: resolved.credentials, ...(fetchImpl ? { fetchImpl } : {}) });
  let ready = true;
  try {
    const scopes = await token.grantedScopes();
    ready = scopes === null || scopes.includes(MEET_RECORDS_SCOPE);
  } catch {
    ready = false;
  }
  return { ready, client: createGoogleMeetRecordsClient({ token, recordCall: createGoogleCallRecorder(env.DB), ...(fetchImpl ? { fetchImpl } : {}) }) };
}

async function meetRecordsFor(env: Env, requestId: string): Promise<MeetRecordsAccess> {
  const accountStore = createD1GoogleAccountStore(createDbClient(env.DB, { namespace: "driveshare", requestId }));
  const key = await importTokenKey(env.DRIVESHARE_TOKEN_ENC_KEY);
  const resolved = await resolveDriveCredentials({ env, store: accountStore, orgId: common.DUB_DEFAULT_ORG_ID, key });
  return resolveMeetRecords(env, resolved);
}

/** 定例の出席 (join from Dub / 人事 report / Meet ingest). */
export function buildAttendanceService(env: Env, ctx: { requestId: string; userId?: string }): AttendanceService {
  const db = createDbClient(env.DB, { namespace: "driveshare", requestId: ctx.requestId });
  let access: Promise<MeetRecordsAccess> | null = null;
  return createAttendanceService({
    meetings: createD1MeetingStore(db),
    store: createD1AttendanceStore(db),
    roster: createIdentityRoleMembership(env.SVC_IDENTITY, { requestId: ctx.requestId, ...(ctx.userId ? { userId: ctx.userId } : {}) }),
    orgId: common.DUB_DEFAULT_ORG_ID,
    now: nowIso,
    meetRecords: () => (access ??= meetRecordsFor(env, ctx.requestId)),
    kick: (soonMs?: number) => kickMeetingSync(env, soonMs),
  });
}

/** The scheduled Meet ingest (MeetingSyncDO alarm). null = skipped (scope missing). */
export async function runScheduledMeetIngest(env: Env, opts: { budget: number; deadline: number }): Promise<IngestResult | null> {
  const requestId = newId("req");
  const access = await meetRecordsFor(env, requestId);
  if (!access.ready) return null;
  const db = createDbClient(env.DB, { namespace: "driveshare", requestId });
  return runMeetIngest(
    { meetings: createD1MeetingStore(db), store: createD1AttendanceStore(db), client: access.client, orgId: common.DUB_DEFAULT_ORG_ID, now: nowIso },
    opts,
  );
}

/** The scheduled 議事録 read (MeetingSyncDO alarm, its own phase). null = skipped (scope missing). */
export async function runScheduledMinutesIngest(env: Env, opts: { budget: number; deadline: number }): Promise<MinutesIngestResult | null> {
  const requestId = newId("req");
  const db = createDbClient(env.DB, { namespace: "driveshare", requestId });
  const accountStore = createD1GoogleAccountStore(db);
  const key = await importTokenKey(env.DRIVESHARE_TOKEN_ENC_KEY);
  const resolved = await resolveDriveCredentials({ env, store: accountStore, orgId: common.DUB_DEFAULT_ORG_ID, key });
  const access = await resolveMeetRecords(env, resolved);
  if (!access.ready) return null;
  const live = !(mockForced(env) || resolved.source === "none" || resolved.source === "unusable");
  const docs = live ? createGoogleDocsClient({ token: createTokenProvider({ credentials: resolved.credentials }) }) : createMockDocsClient();
  return runMinutesIngest(
    { meetings: createD1MeetingStore(db), store: createD1MinutesStore(db), client: access.client, docs, orgId: common.DUB_DEFAULT_ORG_ID, now: nowIso },
    opts,
  );
}

/** Role grants as the system actor (no user): over the real Drive when an account is usable, else
 *  over the mock (live: false — nothing real to share on, but the ledger can still be planned).
 *  `strict` = a 名簿 outage throws instead of reading as "nobody has a Gmail". */
export async function buildSystemRoleGrants(env: Env, opts: { requestId: string; strict?: boolean }): Promise<{ service: RoleGrantsService; live: boolean }> {
  const orgId = common.DUB_DEFAULT_ORG_ID;
  const db = createDbClient(env.DB, { namespace: "driveshare", requestId: opts.requestId });
  const key = await importTokenKey(env.DRIVESHARE_TOKEN_ENC_KEY);
  const resolved = await resolveDriveCredentials({ env, store: createD1GoogleAccountStore(db), orgId, key });
  const live = !(mockForced(env) || resolved.source === "none" || resolved.source === "unusable");
  const service = createRoleGrantsService({
    drive: live
      ? createGoogleDriveShareClient({ token: createTokenProvider({ credentials: resolved.credentials }) })
      : createMockDriveShareClient(),
    roster: createIdentityRoleMembership(env.SVC_IDENTITY, { requestId: opts.requestId }),
    directory: createMemberDirectory(env.SVC_MEMBER, { requestId: opts.requestId }),
    store: createD1RoleGrantStore(db),
    orgId,
    now: nowIso,
    newId: () => newId("dsg"),
    ...(opts.strict ? { strictDirectory: true } : {}),
  });
  return { service, live };
}

/** The hourly Drive共有 follow of role membership (MeetingSyncDO alarm). null = skipped: the mock,
 *  or no usable account — nothing real to share on. */
export async function runScheduledRoleShareSync(env: Env, opts: { budgetMs: number; maxWrites: number; resume?: RoleSyncResume }): Promise<RoleSyncResult | null> {
  const { service, live } = await buildSystemRoleGrants(env, { requestId: newId("req") });
  return live ? service.syncMembers(opts) : null;
}

/** Role follow (POST /internal/role-membership) and the backfill (POST /driveshare/role-grants/reconcile). */
export function buildRoleFollowService(env: Env, ctx: { requestId: string; userId?: string }): RoleFollowService {
  return createRoleFollowService({
    roleGrants: () => buildSystemRoleGrants(env, { requestId: ctx.requestId, strict: true }),
    // A few seconds of Google calls at most: identity is waiting inside an admin request.
    meetings: () => buildMeetingsService(env, ctx, { system: true, googleBudget: 15, syncTimeLimitMs: 3_500 }),
    kickCalendar: () => kickMeetingSync(env, CALENDAR_SHARES_SOON_MS),
  });
}

/** Calendar shares of a role calendar are paced (Google limits): a membership change asks the
 *  MeetingSyncDO cycle to come round this soon to write them. Attendees were already done in-call. */
const CALENDAR_SHARES_SOON_MS = 60_000;

/** 「Googleと連携」 for the acting member. */
export function buildGoogleLinkService(env: Env, ctx: { requestId: string }): GoogleLinkService {
  const db = createDbClient(env.DB, { namespace: "driveshare", requestId: ctx.requestId });
  return createGoogleLinkService({ env, states: createD1GoogleAccountStore(db), attendance: createD1AttendanceStore(db), orgId: common.DUB_DEFAULT_ORG_ID });
}
