// Shared in-memory fakes for drive-share-service unit tests. No network, no real bindings.
import type { PermissionGranter } from "@dub/policy-gate";
import type { identity } from "@dub/types";
import type { Fetcher } from "@cloudflare/workers-types";
import type { ActiveUser, RoleMembership } from "../src/role-membership";
import { createRoleGrantsService, type RoleGrantsService } from "../src/role-grants-service";
import { createInMemoryRoleGrantStore, type RoleGrantStore } from "../src/role-grants-store";
import type { DriveShareClient } from "../src/drive-client";
import { common } from "@dub/types";
import { createGoogleAccountService, type GoogleAccountService } from "../src/google-account";
import { createInMemoryGoogleAccountStore } from "../src/google-account-store";
import type { Env } from "../src/env";
import type { MeetingNotifier } from "../src/meeting-notify";
import { createMeetingsService } from "../src/meetings-service";
import type { MeetingSyncState } from "../src/meeting-sync-state";
import { createInMemoryMeetingStore } from "../src/meetings-store";
import { createInMemoryAttendanceStore } from "../src/attendance-store";
import { createAttendanceService, type MeetRecordsAccess } from "../src/attendance-service";
import { createEmptyMeetRecordsClient } from "../src/google/meet-records-client";
import { createGoogleLinkService } from "../src/google-link";
import { createMockCalendarClient } from "../src/calendar-mock-client";
import { staticMemberDirectory, type MemberDirectory } from "../src/member-directory";
import type { CalendarClient } from "../src/google/calendar-client";

/** Fake PermissionGranter driven by a rule(userId, key) => holds. */
export function memAuthz(rule: (userId: string, perm: identity.PermissionKey) => boolean): PermissionGranter {
  return async (userId, _orgId, keys) => keys.filter((k) => rule(userId, k));
}

/** Granter for a caller holding EXACTLY `keys` (anything else is denied). */
export function memAuthzHolding(...keys: identity.PermissionKey[]): PermissionGranter {
  const held = new Set<string>(keys);
  return memAuthz((_u, perm) => held.has(perm));
}

export const allowAll = memAuthz(() => true);

/** Drive共有 at 閲覧 — may read, must not write. */
export const DRIVE_READER = memAuthzHolding("app:driveshare:view", "drive:read");
/** Drive共有 at 編集 — full surface. */
export const DRIVE_EDITOR = memAuthzHolding("app:driveshare:view", "app:driveshare:edit", "drive:read", "drive:write");

export const AUTHED = { "x-dub-user-id": "usr_1" };

/** Fake role membership: static role->emails and role->name maps. Emails are lowercased
 *  to mirror the real client's normalisation. */
export function fakeRoster(
  members: Record<string, string[]>,
  names: Record<string, string> = {},
  users: ActiveUser[] = [],
): RoleMembership {
  return {
    async listActiveUsers(roleId?: string): Promise<ActiveUser[]> {
      // identity's ?role= filter matches an assignment of any scope (org-wide or one event).
      const out = users.filter((u) => !roleId || u.roleIds.includes(roleId) || !!u.scopedRoleIds?.includes(roleId)).map((u) => ({ ...u, roleIds: [...u.roleIds] }));
      // Role members given only by email become users with a derived id (usr:<email>).
      const byEmail = new Map(out.map((u) => [u.email, u]));
      for (const [rid, emails] of Object.entries(members)) {
        if (roleId && rid !== roleId) continue;
        for (const raw of emails) {
          const email = raw.trim().toLowerCase();
          const known = byEmail.get(email);
          if (known) {
            if (!known.roleIds.includes(rid)) known.roleIds.push(rid);
            continue;
          }
          const user = { id: `usr:${email}`, email, name: email, roleIds: [rid] };
          byEmail.set(email, user);
          out.push(user);
        }
      }
      return out;
    },
    async listRoles() {
      return Object.entries(names).map(([id, name]) => ({ id, name }));
    },
    async listActiveEmails(roleId: string): Promise<string[]> {
      const emails = members[roleId] ?? [];
      return [...new Set(emails.map((e) => e.trim().toLowerCase()))];
    },
    async roleName(roleId: string): Promise<string | null> {
      return names[roleId] ?? null;
    },
  };
}

let idSeq = 0;
let clock = 0;

/** Wire a RoleGrantsService over the mock Drive client + a fake roster + in-memory store. */
export function buildRoleGrants(opts: {
  drive: DriveShareClient;
  roster: RoleMembership;
  store?: RoleGrantStore;
  directory?: MemberDirectory;
  clock?: () => number;
  kick?: () => Promise<void>;
  strictDirectory?: boolean;
}): { service: RoleGrantsService; store: RoleGrantStore } {
  const store = opts.store ?? createInMemoryRoleGrantStore();
  const service = createRoleGrantsService({
    drive: opts.drive,
    roster: opts.roster,
    ...(opts.directory ? { directory: opts.directory } : {}),
    ...(opts.clock ? { clock: opts.clock } : {}),
    ...(opts.kick ? { kick: opts.kick } : {}),
    ...(opts.strictDirectory ? { strictDirectory: true } : {}),
    store,
    orgId: common.DUB_DEFAULT_ORG_ID,
    now: () => `2026-08-13T00:00:${String(clock++ % 60).padStart(2, "0")}.000Z`,
    newId: () => `dsg_test_${++idSeq}`,
  });
  return { service, store };
}

/** Google-account service over an in-memory store with no secrets (status = none). */
export function stubGoogleAccount(): GoogleAccountService {
  return createGoogleAccountService({
    env: {} as Env,
    store: createInMemoryGoogleAccountStore(),
    orgId: common.DUB_DEFAULT_ORG_ID,
    key: null,
    fetchImpl: (async () => {
      throw new Error("no network in unit tests");
    }) as unknown as typeof fetch,
  });
}

/** Every member's login address is a Google account (meetings skip members without one). */
export function googleAtLoginAddress(roster: RoleMembership): MemberDirectory {
  return {
    async googleEmails(userIds) {
      const users = await roster.listActiveUsers();
      return new Map(users.filter((u) => userIds.includes(u.id)).map((u) => [u.id, { gmail: u.email.toLowerCase(), name: u.name }]));
    },
  };
}

/** カレンダー > ミーティング over an in-memory store + the mock calendar (ready account). */
export function buildMeetings(opts: {
  roster?: RoleMembership;
  directory?: MemberDirectory;
  calendar?: CalendarClient;
  calendarReady?: boolean;
  accountId?: string;
  accountEmail?: string | null;
  store?: ReturnType<typeof createInMemoryMeetingStore>;
  googleBudget?: number;
  syncTimeLimitMs?: number;
  now?: () => string;
  meetReady?: boolean;
  attendance?: ReturnType<typeof createInMemoryAttendanceStore>;
  background?: (work: Promise<unknown>) => void;
  syncState?: MeetingSyncState;
  notifier?: MeetingNotifier;
} = {}) {
  const store = opts.store ?? createInMemoryMeetingStore();
  const calendar = opts.calendar ?? createMockCalendarClient();
  let seq = 0;
  let tick = 0;
  const kicks: (number | undefined)[] = [];
  const attendance = opts.attendance ?? createInMemoryAttendanceStore();
  const roster = opts.roster ?? fakeRoster({}, {});
  const service = createMeetingsService({
    store,
    attendance,
    roster,
    directory: opts.directory ?? googleAtLoginAddress(roster),
    account: async () => ({
      accountId: opts.accountId ?? "dga_1",
      email: opts.accountEmail === undefined ? "hackit@gmail.com" : opts.accountEmail,
      calendarReady: opts.calendarReady ?? true,
      meetReady: opts.meetReady ?? true,
      calendar,
    }),
    orgId: common.DUB_DEFAULT_ORG_ID,
    now: opts.now ?? (() => `2026-10-14T00:00:${String(tick++ % 60).padStart(2, "0")}.000Z`),
    newId: () => `dsm_test_${++seq}`,
    kick: async (soonMs?: number) => {
      kicks.push(soonMs);
    },
    ...(opts.googleBudget ? { googleBudget: opts.googleBudget } : {}),
    ...(opts.syncTimeLimitMs ? { syncTimeLimitMs: opts.syncTimeLimitMs } : {}),
    ...(opts.background ? { background: opts.background } : {}),
    ...(opts.syncState ? { syncState: opts.syncState } : {}),
    ...(opts.notifier ? { notifier: opts.notifier } : {}),
  });
  return { service, store, calendar, kicks, attendance };
}

/** 定例の出席 over in-memory meeting + attendance stores and a fake roster. */
export function buildAttendance(opts: {
  roster?: RoleMembership;
  meetings?: ReturnType<typeof createInMemoryMeetingStore>;
  store?: ReturnType<typeof createInMemoryAttendanceStore>;
  now?: () => string;
  meetRecords?: MeetRecordsAccess | null;
} = {}) {
  const meetings = opts.meetings ?? createInMemoryMeetingStore();
  const store = opts.store ?? createInMemoryAttendanceStore();
  const kicks: (number | undefined)[] = [];
  const access = opts.meetRecords === undefined ? { ready: true, client: createEmptyMeetRecordsClient() } : opts.meetRecords;
  const service = createAttendanceService({
    meetings,
    store,
    roster: opts.roster ?? fakeRoster({}, {}),
    orgId: common.DUB_DEFAULT_ORG_ID,
    now: opts.now ?? (() => "2026-10-20T10:00:00.000Z"),
    meetRecords: async () => access,
    kick: async (soonMs?: number) => {
      kicks.push(soonMs);
    },
  });
  return { service, meetings, store, kicks };
}

/** 「Googleと連携」 over in-memory stores (no OAuth client configured unless env says so). */
export function buildGoogleLink(opts: { env?: Env; fetchImpl?: typeof fetch; attendance?: ReturnType<typeof createInMemoryAttendanceStore> } = {}) {
  const states = createInMemoryGoogleAccountStore();
  const attendance = opts.attendance ?? createInMemoryAttendanceStore();
  const service = createGoogleLinkService({
    env: opts.env ?? ({} as Env),
    states,
    attendance,
    orgId: common.DUB_DEFAULT_ORG_ID,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  return { service, states, attendance };
}

/** One call the fake identity binding served. */
export interface IdentityCall {
  method: string;
  path: string;
  /** x-dub-user-id as sent, or null when the call carried no acting user (system). */
  userId: string | null;
  internal: boolean;
}

/**
 * A fake SVC_IDENTITY binding that answers like identity-roster's policy gate does: every
 * route needs the x-dub-internal marker (403 without), `/identity/roles` is key-gated and so
 * 401s a call with no x-dub-user-id (the hourly alarm's system actor), while `/internal/roles`
 * and `/internal/users` serve any marked caller. Single page; `people` is read live, so a
 * test may delete a role or change memberships between syncs.
 */
export function fakeIdentityBinding(people: { users: ActiveUser[]; roles: Record<string, string> }): { binding: Fetcher; calls: IdentityCall[] } {
  const calls: IdentityCall[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const deny = (status: number, code: string, message: string) => json(status, { error: { code, message, retryable: false } });
  const rolesPage = () => json(200, { items: Object.entries(people.roles).map(([id, name]) => ({ id, name })), nextCursor: null });
  const fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const userId = req.headers.get("x-dub-user-id");
    const internal = req.headers.get("x-dub-internal") !== null;
    calls.push({ method: req.method, path: url.pathname, userId, internal });
    if (!internal) return deny(403, "FORBIDDEN", "internal-only");
    if (url.pathname === "/identity/roles") {
      if (!userId) return deny(401, "UNAUTHENTICATED", "no actor");
      return rolesPage();
    }
    if (url.pathname === "/internal/roles") return rolesPage();
    if (url.pathname === "/internal/users") {
      const role = url.searchParams.get("role");
      const items = people.users
        .filter((u) => !role || u.roleIds.includes(role))
        .map((u) => ({ id: u.id, email: u.email, displayName: u.name, roleIds: [...u.roleIds] }));
      return json(200, { items, nextCursor: null });
    }
    return deny(404, "NOT_FOUND", url.pathname);
  };
  return { binding: { fetch } as unknown as Fetcher, calls };
}
