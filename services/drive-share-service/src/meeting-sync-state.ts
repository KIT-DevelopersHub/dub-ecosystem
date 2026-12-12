// What the calendar sync remembers between runs: when it may touch Google Calendar again, and how
// each calendar's shares stood. Lives in MeetingSyncDO storage (no migration). The alarm reads it directly; a request (a write, or a manual
// POST /meetings/sync) goes through the DO, so both see one state and pause() is one atomic step.

/** One calendar's shares as of its last finished reconcile. */
export interface CalendarAclState {
  /** Hash of the share list that reconcile finished for. */
  fingerprint: string | null;
  /** Epoch ms of that reconcile's listAcl. */
  checkedAt: number;
  /** "add:<email>" / "remove:<email>" that failed -> epoch ms of the next try. */
  retryAt: Record<string, number>;
}

export interface MeetingSyncSnapshot {
  /** Epoch ms; no Calendar call from the sync before this. */
  pausedUntil: number | null;
  /** Epoch ms; no share written before this (the pace, whichever run comes next). */
  aclWritesNotBefore: number;
  /** calendarId -> state. */
  acl: Record<string, CalendarAclState>;
  /** The meeting a budget-stopped scan continues at; null = start over. */
  meetingCursor: string | null;
  /** People newly invited per day (JST "YYYY-MM-DD"), the last INVITE_DAYS_KEPT days. Account-wide. */
  inviteDays: Record<string, number>;
}

export interface MeetingSyncState {
  load(): Promise<MeetingSyncSnapshot>;
  /** Pause until `until` unless a pause is already running at `now`. started = this call began it. */
  pause(now: number, until: number): Promise<{ until: number; started: boolean }>;
  /** Count `want` new invitations against today's account-wide `max`; returns how many may go out
   *  (the rest wait for a later run). One atomic step, so two runs cannot both take the same room. */
  reserveInvites(day: string, want: number, max: number): Promise<number>;
  /** Give back reserved invitations that were not sent (the Google call failed). */
  releaseInvites(day: string, count: number): Promise<void>;
  /** Merge: a run saves only the calendars it changed, and only the fields it passes. */
  save(update: { acl?: Record<string, CalendarAclState>; aclWritesNotBefore?: number; meetingCursor?: string | null }): Promise<void>;
}

/** The subset of DurableObjectStorage used here. */
export interface SyncStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

const PAUSED_UNTIL_KEY = "calendarPausedUntil";
const ACL_NOT_BEFORE_KEY = "aclWritesNotBefore";
const ACL_KEY = "aclState";
const CURSOR_KEY = "meetingCursor";
const INVITE_DAYS_KEY = "inviteDays";
const INVITE_DAYS_KEPT = 14;

const keepRecentDays = (days: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).slice(-INVITE_DAYS_KEPT));

export function createStorageSyncState(storage: SyncStorage): MeetingSyncState {
  return {
    async load() {
      return {
        pausedUntil: (await storage.get<number>(PAUSED_UNTIL_KEY)) ?? null,
        aclWritesNotBefore: (await storage.get<number>(ACL_NOT_BEFORE_KEY)) ?? 0,
        acl: (await storage.get<MeetingSyncSnapshot["acl"]>(ACL_KEY)) ?? {},
        meetingCursor: (await storage.get<string | null>(CURSOR_KEY)) ?? null,
        inviteDays: (await storage.get<Record<string, number>>(INVITE_DAYS_KEY)) ?? {},
      };
    },
    async reserveInvites(day, want, max) {
      const days = (await storage.get<Record<string, number>>(INVITE_DAYS_KEY)) ?? {};
      const granted = Math.max(0, Math.min(want, max - (days[day] ?? 0)));
      if (granted > 0) await storage.put(INVITE_DAYS_KEY, keepRecentDays({ ...days, [day]: (days[day] ?? 0) + granted }));
      return granted;
    },
    async releaseInvites(day, count) {
      const days = (await storage.get<Record<string, number>>(INVITE_DAYS_KEY)) ?? {};
      if (count > 0 && days[day] !== undefined) await storage.put(INVITE_DAYS_KEY, { ...days, [day]: Math.max(0, days[day]! - count) });
    },
    async pause(now, until) {
      const current = await storage.get<number>(PAUSED_UNTIL_KEY);
      if (current !== undefined && current > now) return { until: current, started: false };
      await storage.put(PAUSED_UNTIL_KEY, until);
      return { until, started: true };
    },
    async save(update) {
      if (update.acl) await storage.put(ACL_KEY, { ...(await storage.get<MeetingSyncSnapshot["acl"]>(ACL_KEY)), ...update.acl });
      if (update.aclWritesNotBefore !== undefined) await storage.put(ACL_NOT_BEFORE_KEY, update.aclWritesNotBefore);
      if (update.meetingCursor !== undefined) await storage.put(CURSOR_KEY, update.meetingCursor);
    },
  };
}

/** No DO binding (local runs, unit tests): the same rules, per isolate. */
export function createInMemorySyncState(): MeetingSyncState {
  const kv = new Map<string, unknown>();
  return createStorageSyncState({
    get: async <T>(key: string) => kv.get(key) as T | undefined,
    put: async (key, value) => void kv.set(key, value),
  });
}

/** The state of a request path, held by the DO (routes in meeting-sync-do.ts). */
export function createRemoteSyncState(call: (path: string, init?: RequestInit) => Promise<Response>): MeetingSyncState {
  const json = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await call(path, init);
    // A pause that cannot be read must stop the caller, not read as "no pause".
    if (!res.ok) throw new Error(`meeting sync state: ${res.status}`);
    return (await res.json()) as T;
  };
  return {
    load: () => json("/sync-state"),
    pause: (now, until) => json("/sync-state/pause", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ now, until }) }),
    reserveInvites: async (day, want, max) =>
      (await json<{ granted: number }>("/sync-state/invites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "reserve", day, want, max }) })).granted,
    releaseInvites: async (day, count) => {
      await json("/sync-state/invites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "release", day, count }) });
    },
    save: async (update) => void (await json("/sync-state/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(update) })),
  };
}
