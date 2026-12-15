// Pure rules for カレンダー > ミーティング: request validation and recurrence -> RRULE. Meetings are
// always in Japan time (UTC+9, no DST), so JST calendar fields are derived by a fixed offset.
import { errors } from "@dub/errors";
import { meeting } from "@dub/types";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 5000;
export const DURATION_MIN = 5;
export const DURATION_MAX = 720;
const LAST_OCCURRENCE_WINDOW_MS = 62 * 24 * 60 * 60 * 1000;

/** The validated, normalised shape every write works on. */
export interface MeetingFields {
  title: string;
  description: string | null;
  /** Who is invited (never empty). The event's calendar is calendarTargetOf(targets). */
  targets: meeting.MeetingTargetRef[];
  /** UTC ISO (toISOString). */
  startsAt: string;
  durationMinutes: number;
  recurrence: meeting.MeetingRecurrence;
  /** JST date (YYYY-MM-DD), always null for a one-off. */
  until: string | null;
}

/** JST calendar date (YYYY-MM-DD) of an instant. */
export function jstDate(iso: string): string {
  return new Date(Date.parse(iso) + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** RRULE lines for Google's `recurrence` ([] for a one-off). UNTIL is the last instant of the
 *  JST `until` day, in UTC as RFC 5545 requires when DTSTART carries a time zone. */
export function toRecurrence(f: Pick<MeetingFields, "startsAt" | "recurrence" | "until">): string[] {
  if (f.recurrence === "none") return [];
  const parts: string[] = [];
  if (f.recurrence === "weekly") parts.push("FREQ=WEEKLY");
  else if (f.recurrence === "biweekly") parts.push("FREQ=WEEKLY", "INTERVAL=2");
  else {
    // 毎月 第N X曜日, N and X from the first occurrence in JST. A 5th X has no counterpart in
    // most months, so it means "the last X" (-1).
    const local = new Date(Date.parse(f.startsAt) + JST_OFFSET_MS);
    const n = Math.ceil(local.getUTCDate() / 7);
    parts.push("FREQ=MONTHLY", `BYDAY=${n >= 5 ? -1 : n}${BYDAY[local.getUTCDay()]}`);
  }
  if (f.until) {
    const lastInstant = new Date(Date.parse(`${f.until}T23:59:59+09:00`));
    parts.push(`UNTIL=${lastInstant.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
  }
  return [`RRULE:${parts.join(";")}`];
}

/** The inverse of toRecurrence for an event's current rule (possibly edited in Google Calendar);
 *  null when it is not a shape Dub can represent (the stored one is kept). */
export function fromRecurrence(lines: readonly string[]): Pick<MeetingFields, "recurrence" | "until"> | null {
  const rules = lines.filter((l) => l.startsWith("RRULE:"));
  if (lines.length === 0) return { recurrence: "none", until: null };
  if (rules.length !== 1 || rules.length !== lines.length) return null;
  const p = new Map(rules[0]!.slice(6).split(";").map((kv) => kv.split("=") as [string, string]));
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "UNTIL", "WKST"]);
  if ([...p.keys()].some((k) => !allowed.has(k))) return null;
  let recurrence: meeting.MeetingRecurrence;
  const interval = p.get("INTERVAL") ?? "1";
  if (p.get("FREQ") === "WEEKLY" && (interval === "1" || interval === "2") && (!p.has("BYDAY") || !p.get("BYDAY")!.includes(","))) {
    recurrence = interval === "1" ? "weekly" : "biweekly";
  } else if (p.get("FREQ") === "MONTHLY" && interval === "1" && /^-?\d[A-Z]{2}$/.test(p.get("BYDAY") ?? "")) {
    recurrence = "monthly_weekday";
  } else {
    return null;
  }
  const u = p.get("UNTIL");
  if (!u) return { recurrence, until: null };
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(u);
  if (!m) return null;
  // Google's UI writes UNTIL as the next JST midnight (…T150000Z): the last day is 1 s before.
  const instant = m[4] ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) - 1000 : Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00+09:00`);
  return { recurrence, until: jstDate(new Date(instant).toISOString()) };
}

/** End instant of the first occurrence. */
export function endsAt(f: Pick<MeetingFields, "startsAt" | "durationMinutes">): string {
  return new Date(Date.parse(f.startsAt) + f.durationMinutes * 60_000).toISOString();
}

/** When the last occurrence can end at the latest (epoch ms); null = a series with no end date. */
export function lastEndMs(m: Pick<MeetingFields, "startsAt" | "durationMinutes" | "recurrence" | "until">): number | null {
  if (m.recurrence === "none") return Date.parse(endsAt(m));
  if (!m.until) return null;
  // Every kind repeats within this window; asking for it alone keeps a long series under the
  // occurrence cap. Google-side edits of single instances are not seen (occurrenceStarts).
  const from = jstDate(new Date(Date.parse(`${m.until}T00:00:00+09:00`) - LAST_OCCURRENCE_WINDOW_MS).toISOString());
  const last = meeting.occurrenceStarts(m, from, m.until).at(-1);
  return Date.parse(last?.startsAt ?? `${m.until}T23:59:59+09:00`) + m.durationMinutes * 60_000;
}

type Input = Partial<meeting.CreateMeetingRequest>;

/**
 * Validate a create body, or an update body merged over the stored fields (`base`). Role
 * existence is checked by the caller (needs identity); here the targets must merely be
 * well-formed (meeting.parseMeetingTargets). Messages are Japanese, shown as-is by the SPA.
 */
export function validateMeeting(body: unknown, base?: MeetingFields): MeetingFields {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw errors.validationFailed([{ field: "body", reason: "invalid_json" }]);
  }
  const b = body as Input;
  const pick = <K extends keyof Input>(k: K): Input[K] | undefined => (k in b ? b[k] : base?.[k as keyof MeetingFields] as Input[K]);

  const title = pick("title");
  if (typeof title !== "string" || title.trim().length === 0 || title.trim().length > TITLE_MAX) {
    throw errors.validationFailed([{ field: "title", reason: "invalid" }], `タイトルは 1〜${TITLE_MAX} 文字で入力してください。`);
  }

  const rawDescription = pick("description");
  if (rawDescription !== undefined && rawDescription !== null && typeof rawDescription !== "string") {
    throw errors.validationFailed([{ field: "description", reason: "invalid" }], "説明の形式が正しくありません。");
  }
  const description = typeof rawDescription === "string" && rawDescription.trim().length > 0 ? rawDescription.trim() : null;
  if (description && description.length > DESCRIPTION_MAX) {
    throw errors.validationFailed([{ field: "description", reason: "too_long" }], `説明は ${DESCRIPTION_MAX} 文字以内で入力してください。`);
  }

  // targets[] (or the legacy single targetId) from the body, else the stored ones.
  const targets = "targets" in b || "targetId" in b ? meeting.parseMeetingTargets(b) : base?.targets ?? meeting.parseMeetingTargets(b);
  if (!targets) {
    throw errors.validationFailed([{ field: "targets", reason: "required" }], "対象（全体・ロール・メンバー）を1つ以上選んでください。");
  }

  const startsAtRaw = pick("startsAt");
  const startMs = typeof startsAtRaw === "string" ? Date.parse(startsAtRaw) : NaN;
  if (Number.isNaN(startMs)) {
    throw errors.validationFailed([{ field: "startsAt", reason: "invalid" }], "開始日時が正しくありません。");
  }
  const startsAt = new Date(startMs).toISOString();

  const durationMinutes = pick("durationMinutes");
  if (typeof durationMinutes !== "number" || !Number.isInteger(durationMinutes) || durationMinutes < DURATION_MIN || durationMinutes > DURATION_MAX) {
    throw errors.validationFailed(
      [{ field: "durationMinutes", reason: "out_of_range" }],
      `所要時間は ${DURATION_MIN}〜${DURATION_MAX} 分で指定してください。`,
    );
  }

  const recurrence = pick("recurrence");
  if (typeof recurrence !== "string" || !meeting.MEETING_RECURRENCES.includes(recurrence as meeting.MeetingRecurrence)) {
    throw errors.validationFailed([{ field: "recurrence", reason: "invalid" }], "繰り返しの指定が正しくありません。");
  }

  const untilRaw = pick("until");
  let until: string | null = null;
  if (recurrence !== "none" && untilRaw !== undefined && untilRaw !== null && untilRaw !== "") {
    if (typeof untilRaw !== "string" || !isIsoDate(untilRaw)) {
      throw errors.validationFailed([{ field: "until", reason: "invalid" }], "終了日の形式が正しくありません（YYYY-MM-DD）。");
    }
    if (untilRaw < jstDate(startsAt)) {
      throw errors.validationFailed([{ field: "until", reason: "before_start" }], "終了日は初回の日付以降にしてください。");
    }
    until = untilRaw;
  }

  return {
    title: title.trim(),
    description,
    targets,
    startsAt,
    durationMinutes,
    recurrence: recurrence as meeting.MeetingRecurrence,
    until,
  };
}

/** 自分のミーティング (calendar:meetings_own, T-411 PR-1): 招待できるのは、本人を含めて何人までか。 */
export const OWN_MAX_PEOPLE = 10;
/** 自分のミーティング: 1人が JST の1日に作れる数。 */
export const OWN_DAILY_MAX = 5;

/**
 * The fields of a meeting written by someone who holds only meetings_own: targets are individual members
 * only (no 全体, no role), at most OWN_MAX_PEOPLE of them, and the author is always one of them (added when
 * left out). Everything else (title, time, repeat) is free. Throws a 403 with a reason the form can show.
 */
export function restrictToOwn(f: MeetingFields, userId: string): MeetingFields {
  if (f.targets.some((t) => t.kind !== "person")) {
    throw errors.forbidden("全体やロールへの招待は、「ミーティングを設定」の権限が必要です。メンバーを1人ずつ選んでください。", { reason: "own_people_only" });
  }
  const targets = f.targets.some((t) => t.id === userId)
    ? f.targets
    : [{ kind: "person", id: userId } as meeting.MeetingTargetRef, ...f.targets];
  if (targets.length > OWN_MAX_PEOPLE) {
    throw errors.forbidden(`招待できるのは自分を含めて ${OWN_MAX_PEOPLE} 人までです。`, { reason: "own_too_many_people", max: OWN_MAX_PEOPLE });
  }
  return { ...f, targets };
}
