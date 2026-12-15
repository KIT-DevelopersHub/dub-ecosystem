// カレンダー > ミーティング. Meetings are events on the shared Google account connected in Drive共有 >
// 設定. Each target (a role, or "all" = every active member) owns ONE secondary calendar on that
// account (created lazily, named after the role / 全体); every meeting is an event on its target's
// calendar with a Meet link and the target's members as attendees. A target calendar is shared
// read-only with that target's members only (the 全体 one with every active member), so each member
// gets the "add this calendar" mail just for their own roles.
//
// A meeting has one or more targets (全体 / roles / individual members) and invites their union.
// Its event still sits on ONE target calendar (meeting.calendarTargetOf: 全体 if a target, else the
// first role, else the 個別 calendar that is shared with nobody); members of the other targets get
// the invitation only. Calendar shares therefore stay per role, exactly as before.
//
// Invite / share address per member: the 名簿 Gmail. A member without one (hasGoogle false) and the
// shared group / bot addresses (NON_PERSONAL_LOCAL_PARTS) are left out of both: they have no Google
// account, and mailing them only bounced.
// Reconcile (POST /meetings/sync and the hourly MeetingSyncDO alarm) keeps attendees and calendar
// shares in step with role membership, removing ONLY what we added (the invite / ACL ledgers) —
// never a guest or share someone added by hand in Google Calendar.
//
// Workers allow few subrequests per invocation, so Google calls run against a budget. Only the
// meeting scan can leave a run `complete: false`, and it continues where it stopped (meetingCursor),
// so a budget stop ends after one pass over the meetings instead of repeating the same ones.
//
// Writes answer as soon as the event and the D1 row exist: sharing the target calendar costs one
// Google call per member and blew the gateway's 15 s limit (504 although the meeting was made), so
// it is left to the sync the write kicks (MeetingSyncDO, no request deadline).
//
// Google Calendar is the source of truth for an event: create writes the D1 row FIRST (syncedAt
// null) and inserts the event under an id derived from the meeting id, so a request cut off midway
// never leaves an event Dub does not know (the sync finishes it). Reconcile mirrors Google back:
// an event deleted there removes the meeting, an edit there (title / time / repeat) updates it.
//
// Every Meet is opened to anyone with the link (Meet REST, best-effort): right after the event is
// made, and by the sync for meetings made before that or while the Meet scope was missing.
//
// A Google Calendar usage limit ends the run on the spot and pauses the sync (state in
// MeetingSyncDO): QUOTA_PAUSE_MS after a usage limit, RATE_PAUSE_MS after a plain rate limit. While
// paused nothing that mails people is written — creating, editing, deleting, re-syncing a meeting
// answers 409 "paused until …", and the alarm only reads (events.get: it still follows a meeting
// deleted in Google) and writes no invitation, removal or share. Only Calendar counts: Meet REST (openMeet, the ingest) and Drive have quotas of their own, keep
// running, and a limit on them pauses nothing. A limit hit while sharing the calendars pauses only
// the shares (aclWritesNotBefore): attendees — the invites of members who just joined a role — keep
// their hourly turn. Sharing ~60 members on every target calendar is what keeps running into it.
//
// To stay under those limits the sync spends little: a calendar whose share list has not changed
// costs no listAcl (one full check a day still catches changes made in Google), a share that failed
// waits ACL_RETRY_WAIT_MS, share writes are paced (ACL_WRITES_PER_RUN every ACL_WRITE_INTERVAL_MS),
// and invitations are paced too (INVITE_BATCH people per write, INVITE_DAILY_MAX new people a day for
// the whole account; the rest follow on later runs), and a meeting leaves the sync ENDED_SYNC_GRACE_MS after its last occurrence. Once a meeting is over
// its attendees are frozen: Google would mail every change (sendUpdates=all) about a past meeting.
import { errors } from "@dub/errors";
import { meeting } from "@dub/types";
import { EventIdTaken, type CalendarAttendee, type CalendarClient, type CalendarEvent, type CalendarEventInput } from "./google/calendar-client";
import { GoogleQuotaError, isCalendarQuota } from "./drive-client";
import type { AttendanceStore } from "./attendance-store";
import type { MemberDirectory, MemberGoogleInfo } from "./member-directory";
import type { MeetingRow, MeetingStore } from "./meetings-store";
import { DESCRIPTION_MAX, DURATION_MAX, DURATION_MIN, endsAt, fromRecurrence, lastEndMs, OWN_DAILY_MAX, restrictToOwn, TITLE_MAX, toRecurrence, validateMeeting, type MeetingFields } from "./meeting-rules";
import { createInMemorySyncState, type CalendarAclState, type MeetingSyncSnapshot, type MeetingSyncState } from "./meeting-sync-state";
import { meetingRoleIds, type ActiveUser, type RoleMembership } from "./role-membership";

export const ALL_TARGET_NAME = "全体";
export const PEOPLE_CALENDAR_NAME = "個別";
const DELETED_ROLE_NAME = "（削除されたロール）";
const GONE_MEMBER_NAME = "（無効なメンバー）";

/** Each target with its name, for a response (a deleted role / gone member keeps a placeholder). */
export function describeTargets(
  targets: readonly meeting.MeetingTargetRef[],
  roleNames: ReadonlyMap<string, string>,
  userNames: ReadonlyMap<string, string> = new Map(),
): meeting.MeetingTargetInfo[] {
  return targets.map((t) => ({
    ...t,
    name: t.kind === "all" ? ALL_TARGET_NAME : t.kind === "role" ? roleNames.get(t.id) ?? DELETED_ROLE_NAME : userNames.get(t.id) ?? GONE_MEMBER_NAME,
  }));
}

export const targetsLabel = (infos: readonly meeting.MeetingTargetInfo[]) => infos.map((t) => t.name).join("、");

const sameTargets = (a: readonly meeting.MeetingTargetRef[], b: readonly meeting.MeetingTargetRef[]) =>
  a.length === b.length && a.every((t, i) => meeting.targetKey(t) === meeting.targetKey(b[i]!));
const SOON_MS = 60_000;
const SYNC_TIME_LIMIT_MS = 8_000;
/** A list pulls the sync this close, so edits made in Google Calendar show up quickly… */
const LIST_SOON_MS = 15_000;
/** …unless a sync ran this recently (open tabs must not keep Google busy). */
const LIST_KICK_MIN_GAP_MS = 60_000;
/** How long the sync leaves Google Calendar alone after a usage limit. */
export const QUOTA_PAUSE_MS = 6 * 60 * 60 * 1000;
/** …after a plain rate limit (rateLimitExceeded / userRateLimitExceeded): Google says retry later. */
export const RATE_PAUSE_MS = 15 * 60 * 1000;
const RATE_REASONS: ReadonlySet<string> = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
export const pauseMsFor = (reason: string): number => (RATE_REASONS.has(reason) ? RATE_PAUSE_MS : QUOTA_PAUSE_MS);
/** The most people one event write (the insert, or a patch that adds) invites. */
export const INVITE_BATCH = 10;
/** The most people newly invited per day by the whole account (JST day); the rest wait for the next. */
export const INVITE_DAILY_MAX = 15;
/** No cap, only counted (a create is never held back by the day's total). */
const NO_CAP = Number.MAX_SAFE_INTEGER;
const jstDay = (iso: string): string => new Date(Date.parse(iso) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
const jstClock = (ms: number): string => {
  const d = new Date(ms + 9 * 60 * 60 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};
/** A share Google refused (for any reason but a limit) is not retried sooner than this. */
export const ACL_RETRY_WAIT_MS = 24 * 60 * 60 * 1000;
/** A calendar is compared with Google this often even when its share list has not changed. */
export const ACL_FULL_CHECK_MS = 24 * 60 * 60 * 1000;
/** Share writes (add + remove, failed ones too) in one run… */
export const ACL_WRITES_PER_RUN = 10;
/** …and the wait before more. Google publishes no safe rate we could confirm, so this is cautious:
 *  at most 40 writes an hour, against 35 every 2 minutes (1,050 an hour) before. */
export const ACL_WRITE_INTERVAL_MS = 15 * 60 * 1000;
/** A meeting stays in the sync this long after it ended, so edits made in Google still arrive. */
export const ENDED_SYNC_GRACE_MS = 24 * 60 * 60 * 1000;
/** Org-domain mailboxes that are routing aliases / bots, not a person's Google account. */
const ORG_MAIL_DOMAIN = "developershub.jp";
const NON_PERSONAL_LOCAL_PARTS = new Set([
  "member",
  "maintainer",
  "commander-bot",
  "bot",
  // System / shared mailboxes seen in production identity_users (T-418, T-432): no Google account of a person.
  "admin", // Demo Admin
  "account",
  "gcp-admin",
  "info",
  "dev-monitor", // メール監視（システム）
]);
/** An org mailbox that is no person (shared / bot): never invited, never listed as 「未招待」. */
export const isOrgNonPerson = (email: string): boolean => {
  const [local, domain] = email.trim().toLowerCase().split("@");
  return domain === ORG_MAIL_DOMAIN && (NON_PERSONAL_LOCAL_PARTS.has(local ?? "") || /(^|[-_.])bot$/.test(local ?? ""));
};
const NO_CALENDAR_SCOPE =
  "Google アカウントにカレンダーの権限がありません。Drive共有 > 設定 で同じアカウントを「再接続」してください。";

/** The Google account meetings are created as, resolved per request. */
export interface MeetingAccount {
  /** driveshare_google_accounts row id, "secret" (refresh-token secret) or "mock". */
  accountId: string;
  email: string | null;
  /** false = the token lacks the calendar scope (or the account is unusable): reconnect. */
  calendarReady: boolean;
  /** false = the token lacks the Meet settings scope: Meet links stay as Google made them. */
  meetReady: boolean;
  calendar: CalendarClient;
}

export interface MeetingsDeps {
  store: MeetingStore;
  /** Which meetings are 定例 (trackAttendance). */
  attendance: AttendanceStore;
  roster: RoleMembership;
  directory: MemberDirectory;
  account: () => Promise<MeetingAccount>;
  orgId: string;
  now: () => string;
  newId: () => string;
  /** Ensure the sync alarm is scheduled; `soonMs` pulls it earlier (best-effort). */
  kick?: (soonMs?: number) => Promise<void>;
  /** Max Google calls per invocation (default 25). */
  googleBudget?: number;
  /** Wall-clock cap of one sync run (default 8 s, under the gateway's 15 s). */
  syncTimeLimitMs?: number;
  /** Meet links already confirmed open (shared per isolate so the sync checks each once). */
  openedMeets?: Set<string>;
  /** Keeps work alive after the response (waitUntil). Absent = run it inline. */
  background?: (work: Promise<unknown>) => void;
  /** The quota pause (MeetingSyncDO). Absent = per isolate. */
  syncState?: MeetingSyncState;
}

export interface SyncResult extends meeting.SyncMeetingsResponse {
  /** false = stopped at the Google call budget; run again to finish. */
  complete: boolean;
  /** Set when the sync is paused by a Calendar usage limit (epoch ms it ends). Not a reason to
   *  run again: the run is over, and the next one is the hourly alarm. */
  quotaPausedUntil?: number;
  /** Shares are left for a paced continuation, due in this many ms. The run still counts as
   *  complete: the wait is long, and the other phases must not sit behind it. */
  aclContinueMs?: number;
}

export interface MeetingsService {
  /** `onlyFor` = a viewer who holds meetings_own but not meetings_edit (a member): only the meetings they made or are
   *  invited to (a 全体 / role target counts), so another member's private meeting is never listed. */
  list(onlyFor?: string): Promise<meeting.ListMeetingsResponse>;
  targets(userId: string | undefined): Promise<meeting.ListMeetingTargetsResponse>;
  /** `ownOnly` = the caller holds meetings_own but not meetings_edit (a member): individual members only,
   *  at most OWN_MAX_PEOPLE, no 出席 tracking, OWN_DAILY_MAX a day (see restrictToOwn). */
  create(userId: string, body: unknown, ownOnly?: boolean): Promise<meeting.Meeting>;
  /** `ownOnly` as in create, and only a meeting the caller made (never a 定例 or one with a role / 全体 in it). */
  update(id: string, body: unknown, userId?: string, ownOnly?: boolean): Promise<meeting.Meeting>;
  /** `ownOnly` = the caller's id: only a meeting that user made, and not a 定例. */
  remove(id: string, ownOnly?: string): Promise<void>;
  /** Invitees and their answers in Google Calendar; `date` (JST) = one occurrence of a series. */
  attendees(id: string, date?: string, onlyFor?: string): Promise<meeting.ListMeetingAttendeesResponse>;
  /** opts.system = the alarm: a not-ready account is skipped instead of a 409.
   *  opts.aclOnly = a paced continuation: only the calendar shares. */
  sync(opts?: { system?: boolean; aclOnly?: boolean }): Promise<SyncResult>;
  /** One meeting now (参加者を再同期): the same reconcile as the sync, for this meeting only. */
  syncOne(id: string, ownOnly?: string): Promise<meeting.SyncMeetingResponse>;
  /** Read-only, no Google call: the invitations the sync would add / remove now (ledger vs roster).
   *  Ended meetings are counted, never planned: their attendees are frozen. */
  plan(): Promise<meeting.RoleGrantReconcilePlan["calendar"]>;
  /** Whether a meeting still in the sync invites one of these roles (a membership change matters). */
  followsAnyRole(roleIds: readonly string[]): Promise<boolean>;
  /** A role membership change, right now: bring the attendees of every live meeting that invites one
   *  of these roles in line (same reconcile as the sync; ended meetings untouched). Calendar shares
   *  are NOT written here — they are paced against Google's limits and stay with the sync. */
  syncRoles(roleIds: readonly string[] | "all"): Promise<RoleSyncOutcome>;
}

export interface RoleSyncOutcome {
  meetings: number;
  invitedAdded: number;
  invitedRemoved: number;
  /** false = the Google budget ran out (the hourly sync finishes it). */
  complete: boolean;
  /** Why nothing was written: no calendar scope, or the sync is paused by a usage limit. */
  skipped?: "not_ready" | "quota_paused";
}

/** One member to invite. */
interface Invitee {
  userId: string;
  /** Invite address, lowercased (名簿 Gmail, else Dub address). */
  email: string;
  name: string;
  roleIds: string[];
  hasGoogle: boolean;
}

class BudgetExhausted extends Error {
  constructor() {
    super("google call budget exhausted");
    this.name = "BudgetExhausted";
  }
}

/** Wrap a client so it refuses calls once `limit` is spent or past `deadline` (epoch ms). */
function budgeted(client: CalendarClient, limit: number, deadline = Infinity): CalendarClient & { exhausted: () => boolean } {
  let left = limit;
  let hit = false;
  const spend = () => {
    if (left <= 0 || Date.now() > deadline) {
      hit = true;
      throw new BudgetExhausted();
    }
    left--;
  };
  return {
    exhausted: () => hit,
    createCalendar: async (s, tz) => (spend(), client.createCalendar(s, tz)),
    listAcl: async (c) => (spend(), client.listAcl(c)),
    insertAcl: async (c, e) => (spend(), client.insertAcl(c, e)),
    deleteAcl: async (c, r) => (spend(), client.deleteAcl(c, r)),
    insertEvent: async (c, i, o) => (spend(), client.insertEvent(c, i, o)),
    getEvent: async (c, e) => (spend(), client.getEvent(c, e)),
    patchEvent: async (c, e, p, o) => (spend(), client.patchEvent(c, e, p, o)),
    deleteEvent: async (c, e, o) => (spend(), client.deleteEvent(c, e, o)),
    // Up to two calls (look the space up, then patch it).
    openMeet: async (u) => (spend(), spend(), client.openMeet(u)),
  };
}

const lower = (e: string) => e.trim().toLowerCase();

const RESPONSE_ORDER: readonly meeting.MeetingResponseStatus[] = ["accepted", "tentative", "declined", "needsAction"];
const responseOf = (v: unknown): meeting.MeetingResponseStatus =>
  RESPONSE_ORDER.includes(v as meeting.MeetingResponseStatus) ? (v as meeting.MeetingResponseStatus) : "needsAction";

/** Google's id of one occurrence of a recurring event: `<eventId>_<UTC start, basic format>`. */
export function instanceIdFor(eventId: string, startsAt: string): string {
  return `${eventId}_${new Date(startsAt).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`;
}

/** The Google event id of a meeting: base32hex ("a"–"v", digits) as Google requires, unique per meeting. */
export function eventIdFor(meetingId: string): string {
  return `dub${[...new TextEncoder().encode(meetingId)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The meeting fields as Google holds them now (null = nothing to take over). */
function fieldsFromEvent(m: MeetingRow, ev: CalendarEvent): Partial<MeetingFields> | null {
  const startMs = ev.start ? Date.parse(ev.start) : NaN;
  const endMs = ev.end ? Date.parse(ev.end) : NaN;
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || ev.summary === undefined) return null;
  const startsAt = new Date(startMs).toISOString();
  const out: Partial<MeetingFields> = {};
  const title = ev.summary.trim();
  if (title && title.length <= TITLE_MAX && title !== m.title) out.title = title;
  // Google Calendar's editor stores HTML; Dub shows and writes back plain text, so leave such a description alone.
  const d = ev.description;
  if (d !== undefined && d !== m.description && !/<[a-z/][^>]*>/i.test(d ?? "") && (d?.length ?? 0) <= DESCRIPTION_MAX) out.description = d;
  if (startsAt !== m.startsAt) out.startsAt = startsAt;
  const minutes = Math.round((endMs - startMs) / 60_000);
  if (minutes >= DURATION_MIN && minutes <= DURATION_MAX && minutes !== m.durationMinutes) out.durationMinutes = minutes;
  // Never the repeat rule: Dub's recurrence / until is the source of truth (recurrenceDrift).
  return Object.keys(out).length > 0 ? out : null;
}

/** Google's RRULE when it no longer says what Dub stored (null = in line). A "this and following"
 *  edit in Google Calendar ends the series with an UNTIL and starts a new event; Dub never takes
 *  that over on its own, so a sync must not shorten or change the repeat. */
export function recurrenceDrift(m: Pick<MeetingFields, "startsAt" | "recurrence" | "until">, ev: Pick<CalendarEvent, "recurrence">): string[] | null {
  const google = ev.recurrence ?? [];
  // EXDATE etc. (an occurrence deleted in Google) leave the rule itself alone.
  const rule = fromRecurrence(google.filter((l) => l.startsWith("RRULE:")));
  if (rule && rule.recurrence === m.recurrence && rule.until === m.until) return null;
  return google;
}

/** The 409 of a write refused because the sync is paused until `until` (epoch ms). */
function pausedConflict(until: number): Error {
  return errors.conflict(`Google の上限で ${jstClock(until)} まで止めています。時間をおいてやり直してください。`, { reason: "quota_paused", pausedUntil: new Date(until).toISOString() });
}

/** Hash, not the list itself: the state needs no addresses to tell that the list changed. */
async function fingerprintOf(desired: Set<string>, ownerEmail: string | null): Promise<string> {
  const text = JSON.stringify([ownerEmail, ...[...desired].sort()]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function log(event: string, fields: Record<string, unknown>): void {
  console.warn(JSON.stringify({ service: "drive-share-service", event, ...fields }));
}

function fieldsOf(m: MeetingRow): MeetingFields {
  return {
    title: m.title,
    description: m.description,
    targets: m.targets,
    startsAt: m.startsAt,
    durationMinutes: m.durationMinutes,
    recurrence: m.recurrence,
    until: m.until,
  };
}

function eventInput(f: MeetingFields): Omit<CalendarEventInput, "attendees"> {
  return {
    summary: f.title,
    description: f.description,
    start: f.startsAt,
    end: endsAt(f),
    timeZone: meeting.MEETING_TIME_ZONE,
    recurrence: toRecurrence(f),
  };
}

/** The optional trackAttendance flag of a create / update body (undefined = leave as is). */
function trackAttendanceOf(body: unknown): boolean | undefined {
  if (!body || typeof body !== "object" || !("trackAttendance" in body)) return undefined;
  const v = (body as { trackAttendance?: unknown }).trackAttendance;
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw errors.validationFailed([{ field: "trackAttendance", reason: "invalid" }], "「定例として出席を取る」の指定が正しくありません。");
  return v;
}

function toMeeting(m: MeetingRow, targets: meeting.MeetingTargetInfo[], attendeeCount: number, trackAttendance: boolean): meeting.Meeting {
  return {
    id: m.id,
    title: m.title,
    description: m.description,
    targetId: m.targetId,
    targetName: targetsLabel(targets),
    targets,
    startsAt: m.startsAt,
    durationMinutes: m.durationMinutes,
    recurrence: m.recurrence,
    until: m.until,
    meetUrl: m.meetUrl,
    htmlLink: m.htmlLink,
    attendeeCount,
    trackAttendance,
    createdBy: m.createdBy,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

export function createMeetingsService(deps: MeetingsDeps): MeetingsService {
  const { store, orgId } = deps;
  const budgetLimit = deps.googleBudget ?? 25;
  const syncTimeLimit = deps.syncTimeLimitMs ?? SYNC_TIME_LIMIT_MS;
  const openedMeets = deps.openedMeets ?? new Set<string>();
  const syncState = deps.syncState ?? createInMemorySyncState();

  /** Start the pause. Never throws: the limit itself is what the caller must report. */
  async function pauseSync(err: GoogleQuotaError): Promise<number | null> {
    try {
      const now = Date.parse(deps.now());
      const { until, started } = await syncState.pause(now, now + pauseMsFor(err.reason));
      if (started) log("meeting_sync_quota_paused", { pausedUntil: new Date(until).toISOString(), reason: err.reason, operation: err.operation, googleMessage: err.googleMessage });
      return until;
    } catch (cause) {
      log("meeting_sync_quota_pause_failed", { message: cause instanceof Error ? cause.message : String(cause) });
      return null;
    }
  }

  /** 409 while the sync is paused: nothing that would mail people is sent to Google meanwhile. */
  async function assertNotPaused(): Promise<void> {
    const until = (await syncState.load()).pausedUntil;
    if (until !== null && until > Date.parse(deps.now())) throw pausedConflict(until);
  }

  const inviteDay = () => jstDay(deps.now());

  /** Count new invitations against the day (see INVITE_DAILY_MAX); returns how many may go out. A
   *  state that cannot be read grants none: pacing must never fail open. */
  async function reserveInvites(want: number, max: number): Promise<number> {
    if (want <= 0) return 0;
    try {
      return await syncState.reserveInvites(inviteDay(), want, max);
    } catch (cause) {
      log("meeting_invite_reserve_failed", { message: cause instanceof Error ? cause.message : String(cause) });
      return 0;
    }
  }

  async function releaseInvites(count: number): Promise<void> {
    if (count <= 0) return;
    await syncState.releaseInvites(inviteDay(), count).catch((cause: unknown) => log("meeting_invite_release_failed", { message: cause instanceof Error ? cause.message : String(cause) }));
  }

  /** A write that hits the limit tells the sync too: it would only hit the same limit. */
  async function pausingOnQuota<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (isCalendarQuota(err)) await pauseSync(err);
      throw err;
    }
  }

  /** After a write: run the sync within a minute (shares the calendar, follows membership). */
  async function kick(soonMs: number | undefined): Promise<void> {
    try {
      await deps.kick?.(soonMs);
    } catch (err) {
      log("meeting_sync_kick_failed", { message: err instanceof Error ? err.message : String(err) });
    }
  }

  async function readyAccount(): Promise<MeetingAccount> {
    const account = await deps.account();
    if (!account.calendarReady) throw errors.conflict(NO_CALENDAR_SCOPE, { reason: "calendar_scope_missing" });
    return account;
  }

  /** Let anyone with the link join. Best-effort: a Meet that stays restricted never fails the meeting. */
  async function openMeet(cal: CalendarClient, account: MeetingAccount, meetUrl: string | null): Promise<void> {
    if (!account.meetReady || !meetUrl || openedMeets.has(meetUrl)) return;
    try {
      if (await cal.openMeet(meetUrl)) openedMeets.add(meetUrl);
    } catch (err) {
      if (err instanceof BudgetExhausted) throw err;
      log("meeting_meet_open_failed", { message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Role id -> name (internal S2S read, so the system actor gets it too). */
  async function roleNames(): Promise<Map<string, string>> {
    return new Map((await deps.roster.listRoles()).map((r) => [r.id, r.name]));
  }

  /** The meetings `userId` made or is invited to (by person, role or 全体). */
  async function visibleTo(rows: readonly MeetingRow[], userId: string): Promise<MeetingRow[]> {
    const mine = rows.filter((r) => r.createdBy === userId);
    const rest = rows.filter((r) => r.createdBy !== userId);
    if (rest.length === 0) return mine;
    const me = (await deps.roster.listActiveUsers()).find((u) => u.id === userId);
    const user = { id: userId, roleIds: me ? meetingRoleIds(me) : [] };
    const seen = new Set(rows.filter((r) => r.createdBy === userId || meeting.isInMeetingTargets(user, r.targets)).map((r) => r.id));
    return rows.filter((r) => seen.has(r.id));
  }

  /** A meetings_own caller may change only what they made, and never a 定例 (出席を取る会) or one that
   *  already invites a role / 全体 (an admin may have widened it). 全体定例 is therefore never theirs. */
  async function assertOwnedBy(row: MeetingRow, userId: string | undefined): Promise<void> {
    const mine = userId !== undefined && row.createdBy === userId;
    const plain = row.targets.every((t) => t.kind === "person");
    if (mine && plain && !(await deps.attendance.listRegularIds(orgId)).has(row.id)) return;
    throw errors.forbidden("このミーティングは、作った本人でも「ミーティングを設定」の権限がないと変更できません。", { reason: mine ? "own_not_editable" : "not_yours" });
  }

  /** Check a write's targets: each role must exist and each person be an active member, except a
   *  target the meeting already had (a role deleted since stays until someone removes it). Returns
   *  the targets with names, and the name of the calendar the event goes on. */
  async function requireTargets(
    targets: readonly meeting.MeetingTargetRef[],
    kept: readonly meeting.MeetingTargetRef[] = [],
  ): Promise<{ infos: meeting.MeetingTargetInfo[]; calendarName: string }> {
    const keptKeys = new Set(kept.map(meeting.targetKey));
    const names = targets.some((t) => t.kind === "role") ? await roleNames() : new Map<string, string>();
    const users = targets.some((t) => t.kind === "person") ? await deps.roster.listActiveUsers() : [];
    const userNames = new Map(users.map((u) => [u.id, u.name]));
    for (const t of targets) {
      if (keptKeys.has(meeting.targetKey(t))) continue;
      if (t.kind === "role" && !names.has(t.id)) {
        throw errors.validationFailed([{ field: "targets", reason: "unknown_role" }], "対象のロールが見つかりません。");
      }
      if (t.kind === "person" && !userNames.has(t.id)) {
        throw errors.validationFailed([{ field: "targets", reason: "unknown_member" }], "対象のメンバーが見つかりません。");
      }
    }
    const calendarTarget = meeting.calendarTargetOf(targets);
    const calendarName =
      calendarTarget === meeting.ALL_MEMBERS_TARGET_ID ? ALL_TARGET_NAME
      : calendarTarget === meeting.PEOPLE_CALENDAR_TARGET_ID ? PEOPLE_CALENDAR_NAME
      : names.get(calendarTarget) ?? DELETED_ROLE_NAME;
    return { infos: describeTargets(targets, names, userNames), calendarName };
  }

  /** Active members with their invite address (one identity listing + one 名簿 lookup). identity
   *  reads roles per listed user, so narrow to `roleId` whenever only one target is wanted. */
  async function invitees(roleId?: string, strict?: boolean): Promise<Invitee[]> {
    const users = await deps.roster.listActiveUsers(roleId);
    return toInvitees(users, await deps.directory.googleEmails(users.map((u) => u.id), strict ? { strict } : undefined));
  }

  const toInvitees = (users: readonly ActiveUser[], google: ReadonlyMap<string, MemberGoogleInfo>): Invitee[] =>
    users.map((u) => {
      const g = google.get(u.id);
      return { userId: u.id, email: lower(g?.gmail ?? u.email), name: u.name, roleIds: meetingRoleIds(u), hasGoogle: !!g?.gmail };
    });

  /** One invite per address. After the target filter: two accounts can share a Gmail, and the
   *  one kept must belong to the target, or the sync would uninvite the address. */
  const uniqueEmails = (list: Invitee[]) => [...new Map([...list].reverse().map((i) => [i.email, i])).values()].reverse();

  /** Has a Google account to receive the invite / share (see the header). */
  const reachable = (i: Invitee) => {
    if (!i.hasGoogle) return false;
    return !isOrgNonPerson(i.email);
  };

  /** Members of one calendar's target (a role or 全体; the 個別 calendar has none). */
  const membersOf = (all: Invitee[], calendarTargetId: string) =>
    calendarTargetId === meeting.ALL_MEMBERS_TARGET_ID ? all
    : calendarTargetId === meeting.PEOPLE_CALENDAR_TARGET_ID ? []
    : all.filter((i) => i.roleIds.includes(calendarTargetId));

  const inTargets = (i: Invitee, targets: readonly meeting.MeetingTargetRef[]) =>
    meeting.isInMeetingTargets({ id: i.userId, roleIds: i.roleIds }, targets);

  const forTarget = (all: Invitee[], calendarTargetId: string) => uniqueEmails(membersOf(all, calendarTargetId).filter(reachable));

  /** Who a meeting invites: the union of its targets' members. */
  const forTargets = (all: Invitee[], targets: readonly meeting.MeetingTargetRef[]) => {
    const list = uniqueEmails(all.filter((i) => inTargets(i, targets)).filter(reachable));
    if (targets.length < 2) return list;
    // Invited in the order the targets were listed (a few at a time: the first ones go out first).
    const rank = (i: Invitee) => {
      const k = targets.findIndex((t) => meeting.isInMeetingTargets({ id: i.userId, roleIds: i.roleIds }, [t]));
      return k < 0 ? targets.length : k;
    };
    return list.map((i, n) => ({ i, n, r: rank(i) })).sort((a, b) => a.r - b.r || a.n - b.n).map((x) => x.i);
  };

  /** Target members missing from the invite list (`invited` = the ledger's addresses): no 名簿
   *  Gmail, or invitable but not invited yet. Org bot / routing mailboxes are no people: left out. */
  const notInvitedOf = (all: Invitee[], targets: readonly meeting.MeetingTargetRef[], invited: ReadonlySet<string>): meeting.MeetingNotInvitedMember[] => {
    const out = new Map<string, meeting.MeetingNotInvitedMember>();
    for (const i of all) {
      if (out.has(i.userId) || !inTargets(i, targets) || invited.has(i.email)) continue;
      // A bot / shared org mailbox is no person to invite, with or without a 名簿 Gmail.
      if (isOrgNonPerson(i.email)) continue;
      const reason = !i.hasGoogle ? "no_email" : reachable(i) ? "pending" : null;
      if (reason) out.set(i.userId, { userId: i.userId as meeting.MeetingNotInvitedMember["userId"], name: i.name, reason });
    }
    return [...out.values()].sort((a, b) => a.reason.localeCompare(b.reason) || a.name.localeCompare(b.name, "ja"));
  };

  /** A lone role is read narrowed (identity reads roles per listed user); anything else in full. */
  const inviteesOf = async (targets: readonly meeting.MeetingTargetRef[]) => {
    const lone = targets.length === 1 && targets[0]!.kind === "role" ? targets[0]!.id : undefined;
    return forTargets(await invitees(lone), targets);
  };

  /**
   * Whether removing invitees is safe for these targets. A role target with no members at all is
   * likelier an identity glitch than a role emptied on purpose, so it blocks every removal — unless
   * the role list read just now no longer has it (deleted: it contributes nobody, and the other
   * targets' members stay). Same reading as the calendar shares (#812).
   */
  async function removalsSafe(all: Invitee[], targets: readonly meeting.MeetingTargetRef[], isDeleted: (roleId: string) => Promise<boolean>): Promise<boolean> {
    for (const t of targets) {
      if (t.kind !== "role" || all.some((i) => i.roleIds.includes(t.id))) continue;
      if (!(await isDeleted(t.id))) return false;
    }
    return true;
  }

  /** "Is this role gone?" for one run: the role list is read once, on first need. A failed or
   *  empty read answers false (unknown never counts as deleted). */
  function deletedRoleChecker(): (roleId: string) => Promise<boolean> {
    let roleIds: Set<string> | null | undefined;
    return async (roleId) => {
      if (roleId === meeting.ALL_MEMBERS_TARGET_ID || roleId === meeting.PEOPLE_CALENDAR_TARGET_ID) return false;
      if (roleIds === undefined) {
        try {
          const roles = await deps.roster.listRoles();
          roleIds = roles.length > 0 ? new Set(roles.map((r) => r.id)) : null;
        } catch (err) {
          log("meeting_calendar_roles_read_failed", { message: err instanceof Error ? err.message : String(err) });
          roleIds = null;
        }
      }
      return roleIds !== null && !roleIds.has(roleId);
    };
  }

  /** Open the Meet without holding the response; the sync retries one that did not get through. */
  async function openMeetAfterResponse(account: MeetingAccount, meetUrl: string | null): Promise<void> {
    const work = openMeet(account.calendar, account, meetUrl);
    if (deps.background) deps.background(work);
    else await work;
  }

  /** targetId → Google calendar id on the current account; empty when the account cannot be read. */
  async function myCalendarIds(): Promise<Map<string, string>> {
    try {
      const account = await deps.account();
      return new Map((await store.listCalendars(orgId, account.accountId)).map((c) => [c.targetId, c.calendarId]));
    } catch (err) {
      log("meeting_target_calendars_failed", { message: err instanceof Error ? err.message : String(err) });
      return new Map();
    }
  }

  /** The target's calendar on this account, created on first use. */
  async function ensureCalendar(cal: CalendarClient, accountId: string, targetId: string, name: string): Promise<string> {
    const existing = await store.getCalendar(orgId, targetId, accountId);
    if (existing) return existing.calendarId;
    const created = await cal.createCalendar(name, meeting.MEETING_TIME_ZONE);
    const row = await store.insertCalendar({ orgId, targetId, accountId, calendarId: created.id, createdAt: deps.now() });
    return row.calendarId;
  }

  /** Past the last occurrence (a series with no end date never is). */
  const isOver = (m: MeetingFields, nowMs: number) => {
    const end = lastEndMs(m);
    return end !== null && nowMs >= end;
  };

  /** Still worth reading from Google. */
  const inSync = (m: MeetingRow, nowMs: number) => {
    const end = lastEndMs(m);
    return end === null || nowMs < end + ENDED_SYNC_GRACE_MS;
  };

  /** Share one calendar read-only with exactly `desired` (plus whatever was shared by hand). `st` is
   *  updated in place, so the caller saves what was learned even when this throws. */
  async function reconcileAcl(
    cal: CalendarClient,
    calendarId: string,
    desired: Set<string>,
    ownerEmail: string | null,
    st: CalendarAclState,
    pace: { left: number; deferred: boolean },
    nowMs: number,
  ): Promise<void> {
    const fingerprint = await fingerprintOf(desired, ownerEmail);
    const retryDue = Object.values(st.retryAt).some((at) => at <= nowMs);
    if (st.fingerprint === fingerprint && nowMs - st.checkedAt < ACL_FULL_CHECK_MS && !retryDue) return;
    if (pace.left <= 0) {
      pace.deferred = true;
      return;
    }
    const rules = await cal.listAcl(calendarId);
    const shared = new Set(rules.map((r) => r.email).filter((e): e is string => !!e));
    const ledger = await store.listAcl(orgId, calendarId);
    const writes: { key: string; email: string; op: () => Promise<void> }[] = [];
    for (const email of desired) {
      if (shared.has(email) || email === ownerEmail) continue;
      writes.push({
        key: `add:${email}`,
        email,
        op: async () => {
          const rule = await cal.insertAcl(calendarId, email);
          await store.putAcl({ orgId, calendarId, email, ruleId: rule.id });
        },
      });
    }
    for (const row of ledger) {
      if (desired.has(row.email)) continue;
      writes.push({
        key: `remove:${row.email}`,
        email: row.email,
        op: async () => {
          await cal.deleteAcl(calendarId, row.ruleId);
          await store.removeAcl(orgId, calendarId, row.email);
        },
      });
    }
    // A wait ends with what it was for: someone who left and rejoined is tried at once.
    const wanted = new Set(writes.map((w) => w.key));
    for (const key of Object.keys(st.retryAt)) if (!wanted.has(key)) delete st.retryAt[key];

    const due = writes.filter((w) => (st.retryAt[w.key] ?? 0) <= nowMs);
    const batch = due.slice(0, pace.left);
    for (const w of batch) {
      pace.left--;
      try {
        await w.op();
        delete st.retryAt[w.key];
      } catch (err) {
        if (err instanceof BudgetExhausted || isCalendarQuota(err)) throw err;
        // One address Google refuses (e.g. it cannot take a share) must not block the others.
        st.retryAt[w.key] = nowMs + ACL_RETRY_WAIT_MS;
        log("meeting_calendar_acl_failed", { calendarId, email: w.email, message: err instanceof Error ? err.message : String(err) });
      }
    }
    if (batch.length < due.length) {
      pace.deferred = true;
      return; // unfinished: no fingerprint, so the continuation comes back here
    }
    st.fingerprint = fingerprint;
    st.checkedAt = nowMs;
  }

  /** Mirror Google's state of one meeting into D1, then bring its attendees in line with its target. */
  async function reconcileMeeting(
    cal: CalendarClient,
    row: MeetingRow,
    desired: Invitee[],
    /** false = add only (a target read as empty without being deleted). */
    allowRemove = true,
    /** false = the sync is paused: read Google, follow what it holds, write nothing that mails. */
    writes = true,
  ): Promise<{ added: number; removed: number }> {
    let m = row;
    let ev = await cal.getEvent(m.calendarId, m.googleEventId);
    const nowMs = Date.parse(deps.now());
    if (!ev && m.syncedAt === null && isOver(m, nowMs)) {
      // Finishing the create now would mail an invitation to a meeting that has passed.
      log("meeting_sync_create_past_skipped", { meetingId: m.id });
      return { added: 0, removed: 0 };
    }
    if (!ev && m.syncedAt === null) {
      if (!writes) return { added: 0, removed: 0 }; // paused: the create is finished after the pause
      // The create was cut off before its event existed: finish it. A taken id = it was created and
      // already deleted in Google Calendar (falls through to the removal below). Like a create, with
      // the first INVITE_BATCH people only; the rest follow below / on later runs.
      const first = desired.slice(0, INVITE_BATCH);
      const reserved = await reserveInvites(first.length, NO_CAP);
      try {
        ev = await cal.insertEvent(m.calendarId, { ...eventInput(fieldsOf(m)), id: m.googleEventId, attendees: first.map((d) => ({ email: d.email })) });
        await store.replaceInvites(m.id, first.map((d) => ({ meetingId: m.id, email: d.email, userId: d.userId })));
        log("meeting_sync_create_finished", { meetingId: m.id });
        log("meeting_invites_sent", { meetingId: m.id, via: "sync_create", count: first.length, day: inviteDay(), wanted: desired.length });
      } catch (err) {
        await releaseInvites(reserved);
        if (!(err instanceof EventIdTaken)) throw err;
      }
    }
    if (!ev) {
      // Deleted in Google Calendar: Dub follows. Only when the calendar itself still answers — a lost
      // grant or a switched account reads as "gone" too and must never wipe meetings (throws here) —
      // and only if the row still points at that event (a target move meanwhile made a new one).
      await cal.listAcl(m.calendarId);
      if (await store.deleteMeetingIf(m.id, m.calendarId, m.googleEventId)) log("meeting_sync_event_gone_removed", { meetingId: m.id });
      return { added: 0, removed: 0 };
    }
    const pulled = fieldsFromEvent(m, ev);
    if (pulled) {
      m = { ...m, ...pulled, updatedAt: deps.now() };
      log("meeting_sync_pulled_from_google", { meetingId: m.id, fields: Object.keys(pulled) });
    }
    const drift = recurrenceDrift(m, ev);
    if (drift) {
      // Kept as Dub has it (not pulled, not pushed back: a split series would then repeat twice).
      log("meeting_sync_recurrence_drift_kept", { meetingId: m.id, dub: toRecurrence(m), google: drift });
    }
    if (isOver(m, nowMs)) {
      // Judged after the pull: a meeting moved forward in Google is live again.
      await store.updateMeetingIf({ ...m, meetUrl: m.meetUrl ?? ev.meetUrl, htmlLink: m.htmlLink ?? ev.htmlLink, syncedAt: deps.now() }, row.updatedAt);
      return { added: 0, removed: 0 };
    }

    const ledger = await store.listInvites(m.id);
    // An empty target with invites on record is far more likely a transient identity glitch than
    // a role emptied on purpose — never mass-uninvite on it.
    if (desired.length === 0 && ledger.length > 0) {
      log("meeting_sync_empty_target_skipped", { meetingId: m.id, targets: m.targets.map(meeting.targetKey) });
      await store.updateMeetingIf({ ...m, syncedAt: deps.now() }, row.updatedAt);
      return { added: 0, removed: 0 };
    }
    const want = new Map(desired.map((d) => [d.email, d]));
    const removeSet = new Set(allowRemove ? ledger.filter((r) => !want.has(r.email)).map((r) => r.email) : []);
    if (!allowRemove && ledger.some((r) => !want.has(r.email))) {
      log("meeting_sync_removals_held", { meetingId: m.id, targets: m.targets.map(meeting.targetKey) });
    }
    const current = new Set(ev.attendees.map((a) => lower(a.email)));
    const kept: CalendarAttendee[] = ev.attendees.filter((a) => !removeSet.has(lower(a.email)));
    const toAdd = desired.filter((d) => !current.has(d.email));
    const removedFromEvent = ev.attendees.length - kept.length;

    let next = m;
    let adding: Invitee[] = [];
    let patched = false;
    if (toAdd.length > 0 || removedFromEvent > 0) {
      if (!writes) {
        log("meeting_sync_writes_held_paused", { meetingId: m.id, toAdd: toAdd.length, removed: removedFromEvent });
      } else {
        // Few at a time: INVITE_BATCH per write and INVITE_DAILY_MAX new people a day; the next run goes on.
        const room = await reserveInvites(Math.min(toAdd.length, INVITE_BATCH), INVITE_DAILY_MAX);
        adding = toAdd.slice(0, room);
        if (adding.length === 0 && removedFromEvent === 0) {
          log("meeting_sync_invites_deferred", { meetingId: m.id, waiting: toAdd.length });
        } else {
          let result: CalendarEvent;
          try {
            result = await cal.patchEvent(
              m.calendarId,
              m.googleEventId,
              { attendees: [...kept, ...adding.map((d) => ({ email: d.email }))] },
              // Taking people off only: nobody needs an "updated" mail about it.
              adding.length === 0 ? { sendUpdates: "none" } : undefined,
            );
          } catch (err) {
            await releaseInvites(room);
            throw err;
          }
          patched = true;
          if (adding.length > 0) log("meeting_invites_sent", { meetingId: m.id, via: "sync", count: adding.length, day: inviteDay(), waiting: toAdd.length - adding.length });
          next = { ...m, meetUrl: result.meetUrl ?? m.meetUrl, htmlLink: result.htmlLink ?? m.htmlLink };
        }
      }
    }
    if (!patched && (!m.meetUrl || !m.htmlLink)) {
      next = { ...m, meetUrl: m.meetUrl ?? ev.meetUrl, htmlLink: m.htmlLink ?? ev.htmlLink };
    }

    const ledgerEmails = new Set(ledger.map((r) => r.email));
    const nextLedger = [
      ...ledger.filter((r) => !removeSet.has(r.email) || (!patched && removedFromEvent > 0)),
      ...adding.filter((d) => !ledgerEmails.has(d.email)).map((d) => ({ meetingId: m.id, email: d.email, userId: d.userId })),
    ];
    if (removeSet.size > 0 || nextLedger.length !== ledger.length) await store.replaceInvites(m.id, nextLedger);
    if (!(await store.updateMeetingIf({ ...next, syncedAt: deps.now() }, row.updatedAt))) {
      log("meeting_sync_row_changed_skipped", { meetingId: m.id }); // edited meanwhile: the next run catches up
    }
    return { added: adding.length, removed: patched ? removedFromEvent : 0 };
  }

  /** The share step of the sync. Returns ms until a continuation is due, null = nothing left. What
   *  was learned is saved even when a limit ends the step midway. */
  async function syncShares(
    cal: CalendarClient,
    account: MeetingAccount,
    all: Invitee[],
    state: MeetingSyncSnapshot,
    targetDeleted: (roleId: string) => Promise<boolean>,
  ): Promise<number | null> {
    const nowMs = Date.parse(deps.now());
    if (state.aclWritesNotBefore > nowMs) return state.aclWritesNotBefore - nowMs;
    // Same reading as the attendees' empty target: a glitch, never a reason to unshare everyone.
    if (all.length === 0) {
      log("meeting_sync_empty_members_skipped", {});
      return null;
    }
    const owner = account.email ? lower(account.email) : null;
    const pace = { left: ACL_WRITES_PER_RUN, deferred: false };
    const touched: Record<string, CalendarAclState> = {};
    let sharesPausedUntil: number | null = null;
    try {
      for (const c of await store.listCalendars(orgId, account.accountId)) {
        // The 個別 calendar (people-only meetings) is shared with nobody: its people are invited.
        if (c.targetId === meeting.PEOPLE_CALENDAR_TARGET_ID) continue;
        const st: CalendarAclState = { fingerprint: null, checkedAt: 0, ...state.acl[c.calendarId], retryAt: { ...state.acl[c.calendarId]?.retryAt } };
        const before = JSON.stringify(st);
        const desired = new Set(forTarget(all, c.targetId).map((i) => i.email));
        try {
          // A role with no members at all keeps its shares, as its meetings keep their attendees:
          // likelier a glitch than a role emptied on purpose. A role that is gone from a role list
          // read just now is no glitch, though: its calendar loses every share Dub made.
          if (membersOf(all, c.targetId).length === 0) {
            if (!(await targetDeleted(c.targetId))) {
              log("meeting_calendar_empty_target_skipped", { calendarId: c.calendarId, targetId: c.targetId });
              continue;
            }
            const recorded = (await store.listAcl(orgId, c.calendarId)).length;
            if (recorded === 0) continue; // already revoked; shares added by hand stay
            log("meeting_calendar_target_deleted_revoking", { calendarId: c.calendarId, targetId: c.targetId, count: recorded });
            desired.clear();
          }
          await reconcileAcl(cal, c.calendarId, desired, owner, st, pace, nowMs);
        } catch (err) {
          if (err instanceof BudgetExhausted) {
            pace.deferred = true; // the paced continuation, not the two-minute one
            break;
          }
          if (isCalendarQuota(err)) {
            // Shares only: a share limit must not hold back the invites of people who just joined a role.
            sharesPausedUntil = nowMs + pauseMsFor(err.reason);
            log("meeting_shares_quota_paused", { pausedUntil: new Date(sharesPausedUntil).toISOString(), reason: err.reason, operation: err.operation, googleMessage: err.googleMessage });
            break;
          }
          log("meeting_calendar_acl_sync_failed", { calendarId: c.calendarId, message: err instanceof Error ? err.message : String(err) });
        } finally {
          if (JSON.stringify(st) !== before) touched[c.calendarId] = st;
        }
      }
    } finally {
      const notBefore = sharesPausedUntil ?? (pace.deferred ? nowMs + ACL_WRITE_INTERVAL_MS : null);
      await syncState
        .save({ acl: touched, ...(notBefore !== null ? { aclWritesNotBefore: notBefore } : {}) })
        .catch((err: unknown) => log("meeting_acl_state_save_failed", { message: err instanceof Error ? err.message : String(err) }));
    }
    if (sharesPausedUntil !== null) return sharesPausedUntil - nowMs;
    return pace.deferred ? ACL_WRITE_INTERVAL_MS : null;
  }

  /** The Meet step of the sync (Meet REST, not Calendar: it also runs during a pause). */
  async function openMeets(cal: CalendarClient, account: MeetingAccount): Promise<void> {
    const nowMs = Date.parse(deps.now());
    // Re-read: reconcile may have just filled in a Meet link.
    try {
      for (const m of await store.listMeetings(orgId)) {
        if (m.accountId === account.accountId && inSync(m, nowMs)) await openMeet(cal, account, m.meetUrl);
      }
    } catch (err) {
      if (!(err instanceof BudgetExhausted)) throw err;
    }
  }

  const service: MeetingsService = {
    async list(onlyFor) {
      const [allRows, counts, regulars] = await Promise.all([store.listMeetings(orgId), store.inviteCounts(orgId), deps.attendance.listRegularIds(orgId)]);
      const rows = onlyFor === undefined ? allRows : await visibleTo(allRows, onlyFor);
      // Ended meetings never move syncedAt again: counting them would kick on every list.
      const nowMs = Date.parse(deps.now());
      const synced = rows.filter((r) => inSync(r, nowMs));
      const lastSync = Math.max(0, ...synced.map((r) => (r.syncedAt ? Date.parse(r.syncedAt) : 0)));
      if (synced.length > 0 && nowMs - lastSync > LIST_KICK_MIN_GAP_MS) await kick(LIST_SOON_MS);
      let names = new Map<string, string>();
      if (rows.some((r) => r.targets.some((t) => t.kind === "role"))) {
        try {
          names = await roleNames();
        } catch (err) {
          log("meeting_role_names_failed", { message: err instanceof Error ? err.message : String(err) });
        }
      }
      let userNames = new Map<string, string>();
      if (rows.some((r) => r.targets.some((t) => t.kind === "person"))) {
        try {
          userNames = new Map((await deps.roster.listActiveUsers()).map((u) => [u.id, u.name]));
        } catch (err) {
          log("meeting_member_names_failed", { message: err instanceof Error ? err.message : String(err) });
        }
      }
      let account: meeting.MeetingAccountState = { email: null, calendarReady: false };
      try {
        const a = await deps.account();
        account = { email: a.email, calendarReady: a.calendarReady };
      } catch (err) {
        log("meeting_account_state_failed", { message: err instanceof Error ? err.message : String(err) });
      }
      return {
        items: rows.map((r) => toMeeting(r, describeTargets(r.targets, names, userNames), counts.get(r.id) ?? 0, regulars.has(r.id))),
        account,
      };
    },

    async targets(userId) {
      const [roles, users, calendars] = await Promise.all([deps.roster.listRoles(), deps.roster.listActiveUsers(), myCalendarIds()]);
      const roleIdsOf = new Map(users.map((u) => [u.id, meetingRoleIds(u)]));
      const me = users.find((u) => u.id === userId);
      const items: meeting.MeetingTarget[] = [
        { id: meeting.ALL_MEMBERS_TARGET_ID, name: ALL_TARGET_NAME, memberCount: users.length, isMine: true },
        ...roles.map((r) => ({
          id: r.id,
          name: r.name,
          memberCount: users.filter((u) => roleIdsOf.get(u.id)!.includes(r.id)).length,
          isMine: !!me && roleIdsOf.get(me.id)!.includes(r.id),
        })),
      ].map((t) => {
        // Only the caller's own calendars: those are the ones shared with them (no share mail any more).
        const calendarId = t.isMine ? calendars.get(t.id) : undefined;
        return calendarId ? { ...t, calendarId } : t;
      });
      const people = users.map((u) => ({ id: u.id as meeting.MeetingPersonOption["id"], name: u.name })).sort((a, b) => a.name.localeCompare(b.name, "ja"));
      return { items, people };
    },

    async create(userId, body, ownOnly = false) {
      let f = validateMeeting(body);
      const track = trackAttendanceOf(body) ?? false;
      if (ownOnly) {
        f = restrictToOwn(f, userId);
        if (track) throw errors.forbidden("出席を取る定例は、「ミーティングを設定」の権限が必要です。", { reason: "own_no_attendance" });
        const today = jstDay(deps.now());
        const made = (await store.listMeetings(orgId)).filter((r) => r.createdBy === userId && jstDay(r.createdAt) === today).length;
        if (made >= OWN_DAILY_MAX) {
          throw errors.forbidden(`1日に作れるミーティングは ${OWN_DAILY_MAX} 件までです。明日またお試しください。`, { reason: "own_daily_limit", max: OWN_DAILY_MAX });
        }
      }
      await assertNotPaused();
      const began = Date.now();
      const [{ infos, calendarName }, account, everyone] = await Promise.all([requireTargets(f.targets), readyAccount(), inviteesOf(f.targets)]);
      // The first INVITE_BATCH people only (in the order the targets were listed); the sync adds the
      // rest a few a day. The ledger holds just the people actually invited.
      const members = everyone.slice(0, INVITE_BATCH);
      const calendarTarget = meeting.calendarTargetOf(f.targets);
      const cal = budgeted(account.calendar, budgetLimit);
      const preparedAt = Date.now();

      const calendarId = await ensureCalendar(cal, account.accountId, calendarTarget, calendarName);
      const calendarAt = Date.now();
      const at = deps.now();
      const id = deps.newId();
      const row: MeetingRow = {
        id,
        orgId,
        targetId: calendarTarget,
        targets: f.targets,
        accountId: account.accountId,
        calendarId,
        googleEventId: eventIdFor(id),
        title: f.title,
        description: f.description,
        startsAt: f.startsAt,
        durationMinutes: f.durationMinutes,
        recurrence: f.recurrence,
        until: f.until,
        meetUrl: null,
        htmlLink: null,
        createdBy: userId,
        createdAt: at,
        updatedAt: at,
        // null until the event exists: a run cut off before that is finished by the sync.
        syncedAt: null,
      };
      const reserved = await reserveInvites(members.length, NO_CAP);
      await store.insertMeeting(row);
      let done: MeetingRow;
      let insertMs: number;
      try {
        await store.replaceInvites(row.id, members.map((m) => ({ meetingId: row.id, email: m.email, userId: m.userId })));
        await kick(SOON_MS);
        const insertAt = Date.now();
        const ev = await cal.insertEvent(calendarId, { ...eventInput(f), id: row.googleEventId, attendees: members.map((m) => ({ email: m.email })) });
        insertMs = Date.now() - insertAt;
        done = { ...row, meetUrl: ev.meetUrl, htmlLink: ev.htmlLink, syncedAt: deps.now() };
        await store.updateMeeting(done);
      } catch (err) {
        // Neither half may outlive a failed create. A refused insert left no event, and one more
        // call would only spend more of the limit.
        await releaseInvites(reserved);
        if (!isCalendarQuota(err)) await account.calendar.deleteEvent(calendarId, row.googleEventId).catch(() => undefined);
        await store.deleteMeeting(row.id).catch(() => undefined);
        throw err;
      }
      await openMeetAfterResponse(account, done.meetUrl);
      if (track) await deps.attendance.setRegular(orgId, done.id, true, userId, deps.now());
      log("meeting_invites_sent", { meetingId: id, via: "create", count: members.length, day: inviteDay(), waiting: everyone.length - members.length });
      log("meeting_create_timing", { meetingId: id, attendees: members.length, prepareMs: preparedAt - began, calendarMs: calendarAt - preparedAt, insertEventMs: insertMs, totalMs: Date.now() - began });
      return toMeeting(done, infos, members.length, track);
    },

    async update(id, body, userId, ownOnly = false) {
      const row = await store.getMeeting(orgId, id);
      if (!row) throw errors.notFound("meeting", id);
      if (ownOnly) await assertOwnedBy(row, userId);
      let f = validateMeeting(body, fieldsOf(row));
      const track = trackAttendanceOf(body);
      if (ownOnly) {
        f = restrictToOwn(f, userId!);
        if (track) throw errors.forbidden("出席を取る定例は、「ミーティングを設定」の権限が必要です。", { reason: "own_no_attendance" });
      }
      await assertNotPaused();
      const { infos, calendarName } = await requireTargets(f.targets, row.targets);
      const calendarTarget = meeting.calendarTargetOf(f.targets);
      const targetsChanged = !sameTargets(f.targets, row.targets);
      const account = await readyAccount();
      if (account.accountId !== row.accountId) {
        throw errors.conflict("このミーティングは以前の Google アカウントで作成されています。削除して作り直してください。", { reason: "account_switched" });
      }
      const cal = budgeted(account.calendar, budgetLimit);
      const at = deps.now();
      let next: MeetingRow;
      let attendeeCount: number;

      if (calendarTarget !== row.targetId) {
        // Moving calendar = a new event on the other calendar (new Meet link), then drop the old one.
        const members = (await inviteesOf(f.targets)).slice(0, INVITE_BATCH); // the rest: the sync, a few a day
        const calendarId = await ensureCalendar(cal, account.accountId, calendarTarget, calendarName);
        const reserved = await reserveInvites(members.length, NO_CAP);
        let ev: CalendarEvent;
        try {
          ev = await cal.insertEvent(calendarId, { ...eventInput(f), attendees: members.map((m) => ({ email: m.email })) });
        } catch (err) {
          await releaseInvites(reserved);
          throw err;
        }
        log("meeting_invites_sent", { meetingId: row.id, via: "update_move", count: members.length, day: inviteDay() });
        next = { ...row, ...f, targetId: calendarTarget, calendarId, googleEventId: ev.id, meetUrl: ev.meetUrl, htmlLink: ev.htmlLink, updatedAt: at, syncedAt: at };
        await store.updateMeeting(next);
        await store.replaceInvites(row.id, members.map((m) => ({ meetingId: row.id, email: m.email, userId: m.userId })));
        await openMeetAfterResponse(account, next.meetUrl);
        try {
          await account.calendar.deleteEvent(row.calendarId, row.googleEventId);
        } catch (err) {
          if (isCalendarQuota(err)) await pauseSync(err);
          log("meeting_old_event_delete_failed", { meetingId: row.id, message: err instanceof Error ? err.message : String(err) });
        }
        attendeeCount = members.length;
      } else {
        // Only what changed: a time change must not write back a title or description edited in
        // Google Calendar that the sync has not pulled yet (or never will: HTML descriptions).
        const { summary, description, recurrence, ...when } = eventInput(f);
        // Targets changed on the same calendar: re-invite now (the sync would only within a minute).
        // Guests added by hand stay, and only invites we made are removed, as in the sync.
        let invites: { attendees: CalendarAttendee[]; ledger: { meetingId: string; email: string; userId: string | null }[]; reserved: number; added: number } | null = null;
        if (targetsChanged) {
          const [all, current, ledger] = await Promise.all([invitees(), cal.getEvent(row.calendarId, row.googleEventId), store.listInvites(row.id)]);
          const desired = forTargets(all, f.targets);
          const allowRemove = desired.length > 0 && (await removalsSafe(all, f.targets, deletedRoleChecker()));
          if (current && !isOver({ ...fieldsOf(row), ...f }, Date.parse(at))) {
            const want = new Set(desired.map((d) => d.email));
            const drop = new Set(allowRemove ? ledger.filter((r) => !want.has(r.email)).map((r) => r.email) : []);
            const present = new Set(current.attendees.map((a) => lower(a.email)));
            // New people a few at a time (see INVITE_BATCH / INVITE_DAILY_MAX); the sync adds the rest.
            const missing = desired.filter((d) => !present.has(d.email));
            const room = await reserveInvites(Math.min(missing.length, INVITE_BATCH), INVITE_DAILY_MAX);
            const adding = missing.slice(0, room);
            const addingSet = new Set(adding.map((d) => d.email));
            invites = {
              attendees: [...current.attendees.filter((a) => !drop.has(lower(a.email))), ...adding.map((d) => ({ email: d.email }))],
              ledger: [
                ...ledger.filter((r) => !drop.has(r.email)),
                ...desired.filter((d) => !ledger.some((r) => r.email === d.email) && (present.has(d.email) || addingSet.has(d.email))).map((d) => ({ meetingId: row.id, email: d.email, userId: d.userId })),
              ],
              reserved: room,
              added: adding.length,
            };
          }
        }
        let ev: CalendarEvent;
        try {
          ev = await cal.patchEvent(row.calendarId, row.googleEventId, {
            ...when,
            ...(f.title !== row.title ? { summary } : {}),
            ...(f.description !== row.description ? { description } : {}),
            // Always the whole rule (no UNTIL when cleared) onto the series itself: a save in Dub
            // puts back whatever Google holds, and an end date cleared in Dub is cleared in Google.
            recurrence,
            ...(invites ? { attendees: invites.attendees } : {}),
          });
        } catch (err) {
          if (invites) await releaseInvites(invites.reserved);
          throw err;
        }
        if (invites && invites.added > 0) log("meeting_invites_sent", { meetingId: row.id, via: "update", count: invites.added, day: inviteDay() });
        if (recurrenceDrift(f, ev)) log("meeting_update_recurrence_not_applied", { meetingId: row.id, sent: recurrence, google: ev.recurrence });
        next = { ...row, ...f, meetUrl: ev.meetUrl ?? row.meetUrl, htmlLink: ev.htmlLink ?? row.htmlLink, updatedAt: at };
        await store.updateMeeting(next);
        if (invites) await store.replaceInvites(row.id, invites.ledger);
        attendeeCount = invites ? invites.ledger.length : (await store.listInvites(row.id)).length;
      }
      await kick(SOON_MS);
      if (track !== undefined) await deps.attendance.setRegular(orgId, row.id, track, userId ?? row.createdBy, deps.now());
      const regular = track ?? (await deps.attendance.listRegularIds(orgId)).has(row.id);
      return toMeeting(next, infos, attendeeCount, regular);
    },

    async remove(id, ownOnly) {
      const row = await store.getMeeting(orgId, id);
      if (!row) throw errors.notFound("meeting", id);
      if (ownOnly !== undefined) await assertOwnedBy(row, ownOnly);
      await assertNotPaused(); // a delete mails a cancellation to everyone
      const account = await readyAccount();
      if (account.accountId === row.accountId) {
        await account.calendar.deleteEvent(row.calendarId, row.googleEventId);
      } else {
        log("meeting_delete_other_account", { meetingId: id, accountId: row.accountId });
      }
      await store.deleteMeeting(id);
    },

    async attendees(id, date, onlyFor) {
      if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw errors.validationFailed([{ field: "date", reason: "invalid" }], "日付の形式が正しくありません。");
      }
      const row = await store.getMeeting(orgId, id);
      if (!row || (onlyFor !== undefined && (await visibleTo([row], onlyFor)).length === 0)) throw errors.notFound("meeting", id);
      const [ledger, users] = await Promise.all([store.listInvites(row.id), deps.roster.listActiveUsers()]);
      const nameOf = new Map(users.map((u) => [u.id, u.name]));
      const byEmail = new Map(ledger.map((r) => [r.email, r]));

      // Read-only and best-effort: answers are a nicety, the invitee list must still show.
      let ev: CalendarEvent | null = null;
      let available = false;
      try {
        const [account, state] = await Promise.all([deps.account(), syncState.load()]);
        const paused = state.pausedUntil !== null && state.pausedUntil > Date.parse(deps.now());
        if (account.calendarReady && account.accountId === row.accountId && !paused && row.syncedAt !== null) {
          const cal = budgeted(account.calendar, 2);
          const occ = date && row.recurrence !== "none" ? meeting.occurrenceStarts(row, date, date)[0] : undefined;
          if (occ) ev = await cal.getEvent(row.calendarId, instanceIdFor(row.googleEventId, occ.startsAt));
          ev ??= await cal.getEvent(row.calendarId, row.googleEventId);
          available = ev !== null;
        }
      } catch (err) {
        if (isCalendarQuota(err)) await pauseSync(err);
        log("meeting_attendees_read_failed", { meetingId: id, message: err instanceof Error ? err.message : String(err) });
      }

      const items: meeting.MeetingAttendee[] = [];
      const seen = new Set<string>();
      for (const a of ev?.attendees ?? []) {
        // The shared account itself (organizer) and rooms are not people invited.
        if (a.self === true || a.resource === true) continue;
        const email = lower(a.email);
        if (seen.has(email)) continue;
        seen.add(email);
        const inv = byEmail.get(email);
        const comment = typeof a.comment === "string" && a.comment.trim() ? a.comment.trim() : null;
        const displayName = typeof a.displayName === "string" && a.displayName.trim() ? a.displayName.trim() : null;
        items.push(
          inv?.userId
            ? { userId: inv.userId as meeting.MeetingAttendee["userId"], name: nameOf.get(inv.userId) ?? displayName ?? email, email: null, response: responseOf(a.responseStatus), comment }
            : { userId: null, name: displayName ?? email, email, response: responseOf(a.responseStatus), comment },
        );
      }
      // Invited by Dub but not (yet) on the event Google returned: still invited, no answer.
      for (const r of ledger) {
        if (seen.has(r.email)) continue;
        items.push({ userId: (r.userId ?? null) as meeting.MeetingAttendee["userId"], name: (r.userId && nameOf.get(r.userId)) || r.email, email: r.userId ? null : r.email, response: "needsAction", comment: null });
      }
      items.sort((x, y) => RESPONSE_ORDER.indexOf(x.response) - RESPONSE_ORDER.indexOf(y.response) || x.name.localeCompare(y.name, "ja"));

      // Target members not invited. The 名簿 is read only for those not on the ledger by account,
      // so a fully invited meeting costs no extra read (rows read are near the free-tier cap).
      let notInvited: meeting.MeetingNotInvitedMember[] = [];
      const invitedIds = new Set(ledger.map((r) => r.userId).filter((u): u is string => !!u));
      // An ended meeting's attendees are frozen: nobody is "still to invite".
      const over = isOver(fieldsOf(row), Date.parse(deps.now()));
      const candidates = over ? [] : users.filter((u) => !invitedIds.has(u.id) && meeting.isInMeetingTargets({ id: u.id, roleIds: meetingRoleIds(u) }, row.targets));
      if (candidates.length > 0) {
        try {
          const google = await deps.directory.googleEmails(candidates.map((u) => u.id), { strict: true });
          notInvited = notInvitedOf(toInvitees(candidates, google), row.targets, new Set(ledger.map((r) => r.email)));
        } catch (err) {
          // Unknown is not "no address": say nothing rather than flag everyone.
          log("meeting_not_invited_read_failed", { meetingId: id, message: err instanceof Error ? err.message : String(err) });
        }
      }
      return { items, responsesAvailable: available, notInvited };
    },

    async syncOne(id, ownOnly) {
      const row = await store.getMeeting(orgId, id);
      if (!row) throw errors.notFound("meeting", id);
      if (ownOnly !== undefined) await assertOwnedBy(row, ownOnly);
      const account = await readyAccount();
      if (account.accountId !== row.accountId) {
        throw errors.conflict("このミーティングは以前の Google アカウントで作成されています。削除して作り直してください。", { reason: "account_switched" });
      }
      const state = await syncState.load();
      if (state.pausedUntil !== null && state.pausedUntil > Date.parse(deps.now())) throw pausedConflict(state.pausedUntil);
      const cal = budgeted(account.calendar, budgetLimit, Date.now() + syncTimeLimit);
      // Strict, as the sync: a 名簿 outage must not read as "every Gmail changed".
      const all = await invitees(undefined, true);
      let r: { added: number; removed: number };
      try {
        r = await reconcileMeeting(cal, row, forTargets(all, row.targets), await removalsSafe(all, row.targets, deletedRoleChecker()));
      } catch (err) {
        if (isCalendarQuota(err)) await pauseSync(err);
        if (err instanceof BudgetExhausted) throw errors.upstreamUnavailable("google-calendar", err);
        throw err;
      }
      // The target calendar's shares follow in the paced sync.
      await kick(SOON_MS);
      const ledger = await store.listInvites(row.id);
      log("meeting_sync_one", { meetingId: id, added: r.added, removed: r.removed });
      const over = isOver(fieldsOf(row), Date.parse(deps.now()));
      return { invitedAdded: r.added, invitedRemoved: r.removed, notInvited: over ? [] : notInvitedOf(all, row.targets, new Set(ledger.map((l) => l.email))) };
    },

    async plan() {
      const nowMs = Date.parse(deps.now());
      const rows = await store.listMeetings(orgId);
      // Strict, as the sync: a 名簿 outage must not read as "every Gmail changed".
      const all = await invitees(undefined, true);
      const targetDeleted = deletedRoleChecker();
      const out: meeting.RoleGrantReconcilePlan["calendar"] = { meetings: 0, skippedPast: 0, toInvite: [], toUninvite: [], removalsHeld: [] };
      for (const m of rows) {
        if (isOver(fieldsOf(m), nowMs)) {
          out.skippedPast++;
          continue;
        }
        out.meetings++;
        const desired = forTargets(all, m.targets);
        const want = new Set(desired.map((d) => d.email));
        const ledger = await store.listInvites(m.id);
        const have = new Set(ledger.map((r) => r.email));
        for (const d of desired) if (!have.has(d.email)) out.toInvite.push({ meetingId: m.id, title: m.title, email: d.email });
        const leaving = ledger.filter((r) => !want.has(r.email));
        if (leaving.length === 0) continue;
        // Same holds as reconcileMeeting: an empty target, or a role read as empty but not deleted.
        if (desired.length === 0 || !(await removalsSafe(all, m.targets, targetDeleted))) {
          out.removalsHeld.push(m.id);
          continue;
        }
        for (const r of leaving) out.toUninvite.push({ meetingId: m.id, title: m.title, email: r.email });
      }
      return out;
    },

    async followsAnyRole(roleIds) {
      const wanted = new Set(roleIds);
      const nowMs = Date.parse(deps.now());
      return (await store.listMeetings(orgId)).some((m) => inSync(m, nowMs) && m.targets.some((t) => t.kind === "role" && wanted.has(t.id)));
    },

    async syncRoles(roleIds) {
      const out: RoleSyncOutcome = { meetings: 0, invitedAdded: 0, invitedRemoved: 0, complete: true };
      const account = await deps.account();
      if (!account.calendarReady) return { ...out, skipped: "not_ready" };
      const nowMs = Date.parse(deps.now());
      const state = await syncState.load();
      if (state.pausedUntil !== null && state.pausedUntil > nowMs) return { ...out, skipped: "quota_paused" };
      const wanted = roleIds === "all" ? null : new Set(roleIds);
      const rows = (await store.listMeetings(orgId)).filter(
        (m) => m.accountId === account.accountId && inSync(m, nowMs) && m.targets.some((t) => t.kind === "role" && (!wanted || wanted.has(t.id))),
      );
      if (rows.length === 0) return out;
      const cal = budgeted(account.calendar, budgetLimit, Date.now() + syncTimeLimit);
      // Strict, as the sync: a 名簿 outage must not read as "every Gmail changed".
      const all = await invitees(undefined, true);
      const targetDeleted = deletedRoleChecker();
      try {
        for (const m of rows) {
          try {
            const r = await reconcileMeeting(cal, m, forTargets(all, m.targets), await removalsSafe(all, m.targets, targetDeleted));
            out.meetings++;
            out.invitedAdded += r.added;
            out.invitedRemoved += r.removed;
          } catch (err) {
            if (err instanceof BudgetExhausted) {
              out.complete = false;
              break;
            }
            throw err;
          }
        }
      } catch (err) {
        if (isCalendarQuota(err)) await pauseSync(err);
        throw err;
      }
      log("meeting_role_sync", { roleIds: wanted ? [...wanted] : "all", ...out });
      return out;
    },

    async sync(opts) {
      const syncedAt = deps.now();
      const empty: SyncResult = { syncedAt, meetings: 0, invitedAdded: 0, invitedRemoved: 0, withoutGoogleAccount: [], complete: true };
      const account = await deps.account();
      if (!account.calendarReady) {
        if (opts?.system) {
          log("meeting_sync_skipped_not_ready", { accountId: account.accountId });
          return empty;
        }
        throw errors.conflict(NO_CALENDAR_SCOPE, { reason: "calendar_scope_missing" });
      }
      const cal = budgeted(account.calendar, budgetLimit, Date.now() + syncTimeLimit);
      const state = await syncState.load();
      // Paused: the alarm still reads (it follows a meeting deleted in Google, pulls edits made there)
      // but writes no invitation, removal or share. A hand-started sync says when it may run again.
      const pausedUntil = state.pausedUntil !== null && state.pausedUntil > Date.parse(syncedAt) ? state.pausedUntil : null;
      if (pausedUntil !== null && !opts?.system) throw pausedConflict(pausedUntil);
      if (pausedUntil !== null && opts?.aclOnly) return { ...empty, quotaPausedUntil: pausedUntil };
      const writes = pausedUntil === null;
      // Strict: without the 名簿 every Gmail would read as changed, and the sync would swap all
      // invites and shares to login addresses, then back, mailing everyone both ways.
      const all = await invitees(undefined, true);
      const targetDeleted = deletedRoleChecker();
      const out: SyncResult = { ...empty, withoutGoogleAccount: uniqueEmails(all).filter((i) => !i.hasGoogle && !isOrgNonPerson(i.email)).map((i) => ({ userId: i.userId, name: i.name, email: i.email })) };

      try {
        if (!opts?.aclOnly) {
          const nowMs = Date.parse(syncedAt);
          const rows = (await store.listMeetings(orgId)).filter((m) => m.accountId === account.accountId && inSync(m, nowMs));
          let stoppedAt: string | null = null;
          for (const m of rows.slice(Math.max(0, rows.findIndex((r) => r.id === state.meetingCursor)))) {
            try {
              const r = await reconcileMeeting(cal, m, forTargets(all, m.targets), await removalsSafe(all, m.targets, targetDeleted), writes);
              out.meetings++;
              out.invitedAdded += r.added;
              out.invitedRemoved += r.removed;
            } catch (err) {
              if (err instanceof BudgetExhausted) {
                stoppedAt = m.id;
                break;
              }
              if (isCalendarQuota(err)) throw err;
              log("meeting_sync_failed", { meetingId: m.id, message: err instanceof Error ? err.message : String(err) });
            }
          }
          out.complete = stoppedAt === null;
          if (stoppedAt !== state.meetingCursor) await syncState.save({ meetingCursor: stoppedAt });
        }

        if (!writes) {
          // Read-only: the scan may have stopped at the budget, the next hourly run goes on from there.
          out.complete = true;
          if (account.meetReady) await openMeets(cal, account);
          return { ...out, quotaPausedUntil: pausedUntil };
        }
        if (out.complete) {
          const continueMs = await syncShares(cal, account, all, state, targetDeleted);
          if (continueMs !== null) out.aclContinueMs = continueMs;
        }
      } catch (err) {
        if (!isCalendarQuota(err)) throw err;
        const until = await pauseSync(err);
        if (!opts?.system) throw err;
        return { ...out, ...(until === null ? {} : { quotaPausedUntil: until }) };
      }

      if (opts?.aclOnly) return out;
      // Best-effort, and hourly is often enough: running out here is no reason to run again.
      if (out.complete && account.meetReady) await openMeets(cal, account);
      // Keep the hourly loop alive; an unfinished run continues within a minute.
      if (!opts?.system) await kick(out.complete ? undefined : SOON_MS);
      return out;
    },
  };

  return {
    ...service,
    create: (userId, body, ownOnly) => pausingOnQuota(() => service.create(userId, body, ownOnly)),
    update: (id, body, userId, ownOnly) => pausingOnQuota(() => service.update(id, body, userId, ownOnly)),
    remove: (id, ownOnly) => pausingOnQuota(() => service.remove(id, ownOnly)),
  };
}
