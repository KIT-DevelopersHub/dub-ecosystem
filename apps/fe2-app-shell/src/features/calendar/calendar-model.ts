// Google Calendar-style model — pure, no React, no I/O. Turns the shared task list
// (@dub/types task.Task) into calendar items and lays them out for the day/week/
// month/schedule views.
//
// Day handling is LOCAL (the viewer's calendar), keyed by an integer "day index"
// (days since 1970-01-01 of the local Y/M/D) so arithmetic never trips over DST.
//
// 終日 vs 時刻指定: マイタスク stores date-only values as UTC midnight
// ("2026-10-10T00:00:00.000Z"), so an item whose dates are all UTC midnight is 終日
// and keeps that calendar date. Anything else is a timed 予定 and is placed at its
// local time. The calendar writes timed values WITH the local offset
// ("2026-10-10T09:00:00+09:00") so 9:00 JST never collides with the 終日 encoding.
import type { task } from "@dub/types";

const MS_PER_DAY = 86_400_000;
const MS_PER_MIN = 60_000;
const ALL_DAY_RE = /T00:00:00(?:\.0+)?Z$/;
/** Shortest drawn block for a timed item (a bare 期限 has no duration). */
export const MIN_TIMED_MINUTES = 30;
/** Pixel height of one hour in the 日/週 time grid. */
export const HOUR_PX = 48;
/** Grid snap of the time grid: creating, moving and resizing all land on this. */
export const SNAP_MINUTES = 15;

export type CalendarView = "day" | "week" | "month" | "schedule";

export interface CalendarItem {
  task: task.Task;
  /** 終日 (date-only) item. */
  allDay: boolean;
  /** First / last local day index the item covers (inclusive). */
  startDay: number;
  endDay: number;
  /** Timed items only: the drawn [start, end) instants. */
  start: Date | null;
  end: Date | null;
}

// ── day index helpers ───────────────────────────────────────────────────────

export function dayIndexOf(d: Date): number {
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / MS_PER_DAY);
}

/** Local midnight for a day index. */
export function dateOfDay(day: number): Date {
  const u = new Date(day * MS_PER_DAY);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate());
}

/** "YYYY-MM-DD" for a day index. */
export function dayKeyOf(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Day index for "YYYY-MM-DD" (or the date part of an ISO string). */
export function dayFromKey(key: string): number {
  const [y, m, d] = key.slice(0, 10).split("-").map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / MS_PER_DAY);
}

/** 0 = Sunday. */
export function weekdayOf(day: number): number {
  return (((day + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

export function startOfWeekDay(day: number): number {
  return day - weekdayOf(day);
}

export function startOfMonthDay(day: number): number {
  const d = dateOfDay(day);
  return dayIndexOf(new Date(d.getFullYear(), d.getMonth(), 1));
}

export function addMonthsDay(day: number, delta: number): number {
  const d = dateOfDay(day);
  const target = new Date(d.getFullYear(), d.getMonth() + delta, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return dayIndexOf(new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), lastDay)));
}

/** 6 week rows (42 days) starting on the Sunday on/before the 1st, like Google. */
export function monthGridDays(anchorDay: number): number[] {
  const first = startOfWeekDay(startOfMonthDay(anchorDay));
  return Array.from({ length: 42 }, (_, i) => first + i);
}

/** The visible day range for a view. */
export function visibleDays(view: CalendarView, anchorDay: number): number[] {
  if (view === "day") return [anchorDay];
  if (view === "week") {
    const s = startOfWeekDay(anchorDay);
    return Array.from({ length: 7 }, (_, i) => s + i);
  }
  if (view === "month") return monthGridDays(anchorDay);
  return Array.from({ length: SCHEDULE_DAYS }, (_, i) => anchorDay + i);
}

/** How far ahead the スケジュール view lists. */
export const SCHEDULE_DAYS = 60;

export function shiftAnchor(view: CalendarView, anchorDay: number, dir: 1 | -1): number {
  if (view === "day") return anchorDay + dir;
  if (view === "week") return anchorDay + 7 * dir;
  if (view === "month") return addMonthsDay(anchorDay, dir);
  return anchorDay + SCHEDULE_DAYS * dir;
}

// ── tasks → items ───────────────────────────────────────────────────────────

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t);
}

export function isAllDayValue(iso: string | null | undefined): boolean {
  return !iso || ALL_DAY_RE.test(iso);
}

export function toCalendarItem(t: task.Task): CalendarItem | null {
  const startIso = t.startAt ?? null;
  const dueIso = t.dueAt ?? null;
  const s = parse(startIso);
  const e = parse(dueIso);
  if (!s && !e) return null;

  if (isAllDayValue(startIso) && isAllDayValue(dueIso)) {
    const a = dayFromKey((startIso ?? dueIso)!);
    const b = dayFromKey((dueIso ?? startIso)!);
    return { task: t, allDay: true, startDay: Math.min(a, b), endDay: Math.max(a, b), start: null, end: null };
  }

  const start = (s ?? e)!;
  let end = e ?? s!;
  if (end.getTime() - start.getTime() < MIN_TIMED_MINUTES * MS_PER_MIN) {
    end = new Date(start.getTime() + MIN_TIMED_MINUTES * MS_PER_MIN);
  }
  return {
    task: t,
    allDay: false,
    startDay: dayIndexOf(start),
    endDay: dayIndexOf(new Date(end.getTime() - 1)),
    start,
    end,
  };
}

export function toCalendarItems(tasks: readonly task.Task[]): { items: CalendarItem[]; undated: task.Task[] } {
  const items: CalendarItem[] = [];
  const undated: task.Task[] = [];
  for (const t of tasks) {
    if (t.archivedAt) continue;
    const it = toCalendarItem(t);
    if (it) items.push(it);
    else undated.push(t);
  }
  return { items, undated };
}

/** Items drawn in the 終日 lane: 終日 items plus timed items crossing midnight. */
export function isBannerItem(it: CalendarItem): boolean {
  return it.allDay || it.startDay !== it.endDay;
}

// ── 終日 lane layout (bars spanning columns) ─────────────────────────────────

export interface SpanPlacement {
  item: CalendarItem;
  /** 0-based column within the range. */
  col: number;
  span: number;
  lane: number;
  /** The bar continues past the left / right edge of the range. */
  clipStart: boolean;
  clipEnd: boolean;
}

function compareItems(a: CalendarItem, b: CalendarItem): number {
  if (a.startDay !== b.startDay) return a.startDay - b.startDay;
  const len = b.endDay - b.startDay - (a.endDay - a.startDay);
  if (len !== 0) return len;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  const at = a.start?.getTime() ?? 0;
  const bt = b.start?.getTime() ?? 0;
  if (at !== bt) return at - bt;
  return a.task.title.localeCompare(b.task.title, "ja");
}

/** Greedy lane packing of banner items over [firstDay, firstDay+numDays). */
export function layoutSpans(items: readonly CalendarItem[], firstDay: number, numDays: number): SpanPlacement[] {
  const lastDay = firstDay + numDays - 1;
  const laneEnds: number[] = [];
  const out: SpanPlacement[] = [];
  const visible = items.filter((it) => it.endDay >= firstDay && it.startDay <= lastDay).sort(compareItems);
  for (const item of visible) {
    const from = Math.max(item.startDay, firstDay);
    const to = Math.min(item.endDay, lastDay);
    let lane = laneEnds.findIndex((end) => end < from);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(to);
    } else {
      laneEnds[lane] = to;
    }
    out.push({
      item,
      col: from - firstDay,
      span: to - from + 1,
      lane,
      clipStart: item.startDay < firstDay,
      clipEnd: item.endDay > lastDay,
    });
  }
  return out;
}

// ── timed layout within one day column ──────────────────────────────────────

export interface TimedPlacement {
  item: CalendarItem;
  /** Minutes from local midnight. */
  top: number;
  height: number;
  /** Column within its overlap cluster, and the cluster's column count. */
  column: number;
  columns: number;
}

/** Minutes since local midnight of `day`, clamped to the day. */
function minutesInDay(d: Date, day: number): number {
  const m = Math.round((d.getTime() - dateOfDay(day).getTime()) / MS_PER_MIN);
  return Math.max(0, Math.min(24 * 60, m));
}

export function layoutTimedDay(items: readonly CalendarItem[], day: number): TimedPlacement[] {
  const dayItems = items
    .filter((it) => !isBannerItem(it) && it.startDay === day)
    .map((item) => {
      const top = minutesInDay(item.start!, day);
      const bottom = Math.max(top + MIN_TIMED_MINUTES, minutesInDay(item.end!, day));
      return { item, top, height: bottom - top, column: 0, columns: 1 };
    })
    .sort((a, b) => a.top - b.top || b.height - a.height);

  // Cluster transitively-overlapping blocks, then pack each cluster into columns.
  let cluster: TimedPlacement[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const colEnds: number[] = [];
    for (const p of cluster) {
      let c = colEnds.findIndex((end) => end <= p.top);
      if (c < 0) {
        c = colEnds.length;
        colEnds.push(0);
      }
      colEnds[c] = p.top + p.height;
      p.column = c;
    }
    for (const p of cluster) p.columns = colEnds.length;
    cluster = [];
  };
  for (const p of dayItems) {
    if (cluster.length > 0 && p.top >= clusterEnd) flush();
    cluster.push(p);
    clusterEnd = Math.max(clusterEnd, p.top + p.height);
  }
  flush();
  return dayItems;
}

/** Timed (non-banner) items on a day, by start time — month cells / schedule rows. */
export function timedItemsOn(items: readonly CalendarItem[], day: number): CalendarItem[] {
  return items
    .filter((it) => !isBannerItem(it) && it.startDay === day)
    .sort((a, b) => a.start!.getTime() - b.start!.getTime() || a.task.title.localeCompare(b.task.title, "ja"));
}

/**
 * Which of a day's timed items fit in a month cell with `slots` free rows. When they don't all
 * fit, meetings (e.g. the evening 全体定例) are kept first so they are not always pushed into
 * 「他 N 件」 just because they start late; the kept ones are still drawn in start-time order.
 */
export function pickMonthTimed(timed: readonly CalendarItem[], slots: number): CalendarItem[] {
  const n = Math.max(0, slots);
  if (timed.length <= n) return [...timed];
  const order = new Map(timed.map((it, i) => [it, i]));
  const kept = [...timed]
    .sort((a, b) => Number(isMeetingTask(b.task)) - Number(isMeetingTask(a.task)) || order.get(a)! - order.get(b)!)
    .slice(0, n);
  return kept.sort((a, b) => order.get(a)! - order.get(b)!);
}

/** Every item touching `day` (banners first), for the スケジュール list and "他N件". */
export function itemsOnDay(items: readonly CalendarItem[], day: number): CalendarItem[] {
  const banners = items.filter((it) => isBannerItem(it) && it.startDay <= day && it.endDay >= day).sort(compareItems);
  return [...banners, ...timedItemsOn(items, day)];
}

// ── formatting (Japanese Google Calendar style) ─────────────────────────────

export const WEEKDAYS_JA = ["日", "月", "火", "水", "木", "金", "土"] as const;

const pad2 = (n: number) => String(n).padStart(2, "0");

export function formatTime(d: Date): string {
  return `${d.getHours()}:${pad2(d.getMinutes())}`;
}

/** Gutter label: 午前1時 … 正午 … 午後11時. */
export function formatHourLabel(h: number): string {
  if (h === 12) return "正午";
  return h < 12 ? `午前${h}時` : `午後${h - 12}時`;
}

/** "10月10日（土曜日）" */
export function formatDayLong(day: number): string {
  const d = dateOfDay(day);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS_JA[d.getDay()]}曜日）`;
}

/** Toolbar title: "2026年 10月" / "2026年 9月～10月" / "2026年 10月 10日". */
export function formatRangeTitle(view: CalendarView, anchorDay: number): string {
  const a = dateOfDay(anchorDay);
  if (view === "day") return `${a.getFullYear()}年 ${a.getMonth() + 1}月 ${a.getDate()}日`;
  if (view === "month") return `${a.getFullYear()}年 ${a.getMonth() + 1}月`;
  const days = visibleDays(view, anchorDay);
  const s = dateOfDay(days[0]!);
  const e = dateOfDay(days[days.length - 1]!);
  if (s.getFullYear() !== e.getFullYear()) {
    return `${s.getFullYear()}年 ${s.getMonth() + 1}月～${e.getFullYear()}年 ${e.getMonth() + 1}月`;
  }
  if (s.getMonth() !== e.getMonth()) return `${s.getFullYear()}年 ${s.getMonth() + 1}月～${e.getMonth() + 1}月`;
  return `${s.getFullYear()}年 ${s.getMonth() + 1}月`;
}

/** Compact toolbar title for phones: "10月10日" (日) / "10月". */
export function formatRangeTitleShort(view: CalendarView, anchorDay: number): string {
  const a = dateOfDay(anchorDay);
  return view === "day" ? `${a.getMonth() + 1}月${a.getDate()}日` : `${a.getMonth() + 1}月`;
}

/** Detail/schedule line: "10月10日（土曜日）⋅ 10:00～11:00" or a 終日 range. */
export function formatItemWhen(it: CalendarItem): string {
  if (it.allDay) {
    return it.startDay === it.endDay
      ? formatDayLong(it.startDay)
      : `${formatDayLong(it.startDay)}～${formatDayLong(it.endDay)}`;
  }
  if (it.startDay === it.endDay) {
    return `${formatDayLong(it.startDay)}⋅${formatTime(it.start!)}～${formatTime(it.end!)}`;
  }
  return `${formatDayLong(it.startDay)} ${formatTime(it.start!)}～${formatDayLong(it.endDay)} ${formatTime(it.end!)}`;
}

// ── 予定の種類 / ラベル ─────────────────────────────────────────────────────
// task-service has no item-type or label column, so both ride as tag lines at the
// top of the description ("#休暇", "#ラベル:<roleId>"). Every read/write of the tags
// goes through the helpers below, so moving them to real columns later is a change
// to this block only.
export const VACATION_TAG = "#休暇";
export const VACATION_TITLE = "休暇";
export const LABEL_TAG_PREFIX = "#ラベル:";
/** The label of an untagged item. Every other label key is an identity role id. */
export const PERSONAL_LABEL = "personal";

/** 予定の種類. ミーティング・休暇・予行練習 are kinds of 予定, not separate things. */
export type ItemKind = "event" | "meeting" | "vacation" | "rehearsal";
export const ITEM_KINDS: readonly ItemKind[] = ["event", "meeting", "vacation", "rehearsal"];
export const KIND_TAG: Record<ItemKind, string> = {
  event: "#予定",
  meeting: "#ミーティング",
  vacation: VACATION_TAG,
  rehearsal: "#予行練習",
};

interface ParsedDescription {
  /** null = no kind tag (a マイタスク task, or a 予定 saved before kinds existed) */
  kind: ItemKind | null;
  /** PERSONAL_LABEL or a role id */
  label: string;
  /** a ラベル tag line was present */
  labelled: boolean;
  body: string;
}

function parseDescription(description: string | null): ParsedDescription {
  const lines = (description ?? "").split("\n");
  let kind: ItemKind | null = null;
  let label = PERSONAL_LABEL;
  let labelled = false;
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const k = ITEM_KINDS.find((x) => KIND_TAG[x] === line);
    if (k) kind = k;
    else if (line.startsWith(LABEL_TAG_PREFIX) && line.length > LABEL_TAG_PREFIX.length) {
      label = line.slice(LABEL_TAG_PREFIX.length);
      labelled = true;
    } else break;
  }
  const body = i === 0 ? (description ?? "") : lines.slice(i).join("\n").trim();
  return { kind, label, labelled, body };
}

export function isVacationTask(t: Pick<task.Task, "description">): boolean {
  return parseDescription(t.description).kind === "vacation";
}

/**
 * 予定 vs タスク. A 予定 is anything the calendar wrote: a kind or ラベル tag, or (for
 * 予定 saved before the kind tag existed) a timed value outside any event/team — the
 * calendar never sets those, マイタスク only stores dates. Everything else is a タスク.
 * (A タスク whose description starts with a tag line like "#予定" reads as a 予定.)
 */
export function isScheduleTask(t: Pick<task.Task, "description" | "startAt" | "dueAt" | "eventId" | "teamId">): boolean {
  const p = parseDescription(t.description);
  if (p.kind || p.labelled) return true;
  if (t.eventId || t.teamId) return false;
  return !(isAllDayValue(t.startAt) && isAllDayValue(t.dueAt));
}

/** The 予定の種類 of a 予定 (untagged 予定 are plain 予定). */
export function kindOf(t: Pick<task.Task, "description">): ItemKind {
  return parseDescription(t.description).kind ?? "event";
}

/** Meeting occurrences ride the views as synthetic tasks whose id carries this prefix. */
export const MEETING_ITEM_PREFIX = "meet:";

export function isMeetingTask(t: Pick<task.Task, "id">): boolean {
  return t.id.startsWith(MEETING_ITEM_PREFIX);
}

/** A meeting still being registered (optimistic row, id "tmp_…" until the server answers). */
export function isPendingMeetingTask(t: Pick<task.Task, "id">): boolean {
  return t.id.startsWith(`${MEETING_ITEM_PREFIX}tmp_`);
}

/** The item's label key (PERSONAL_LABEL when untagged). */
export function labelOf(t: Pick<task.Task, "description">): string {
  return parseDescription(t.description).label;
}

/** The description the user wrote (the tag lines removed). */
export function userDescription(t: Pick<task.Task, "description">): string {
  return parseDescription(t.description).body;
}

/** Stored description for a draft (tag lines first). */
export function encodeDescription(d: Pick<EventDraft, "kind" | "label" | "description">): string {
  // The kind tag is always written so a 終日 予定 is never mistaken for a タスク.
  const lines: string[] = [KIND_TAG[d.kind]];
  if (d.label !== PERSONAL_LABEL) lines.push(`${LABEL_TAG_PREFIX}${d.label}`);
  const body = d.description.trim();
  if (body) lines.push(body);
  return lines.join("\n");
}

/** Switch a draft's kind the way Google's 予定/不在 tabs do: 休暇 defaults to 終日. */
export function withKind(d: EventDraft, kind: ItemKind): EventDraft {
  if (d.kind === kind) return d;
  return kind === "vacation" ? { ...d, kind, allDay: true } : { ...d, kind };
}

// ── draft (create / edit form) ──────────────────────────────────────────────

export interface EventDraft {
  kind: ItemKind;
  /** PERSONAL_LABEL or a role id */
  label: string;
  title: string;
  description: string;
  allDay: boolean;
  /** "YYYY-MM-DD" */
  startDate: string;
  endDate: string;
  /** "HH:MM" (ignored when allDay) */
  startTime: string;
  endTime: string;
}

export function minutesToHHMM(m: number): string {
  const c = Math.max(0, Math.min(24 * 60 - 1, m));
  return `${pad2(Math.floor(c / 60))}:${pad2(c % 60)}`;
}

export function hhmmToMinutes(s: string): number {
  const [h, m] = s.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** "+09:00" style offset of the local zone at a given local date/time. */
function offsetFor(date: Date): string {
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function localIso(dateKey: string, hhmm: string): string {
  const [y, mo, d] = dateKey.split("-").map(Number);
  const mins = hhmmToMinutes(hhmm);
  const local = new Date(y!, mo! - 1, d!, Math.floor(mins / 60), mins % 60);
  return `${dateKey}T${hhmm}:00${offsetFor(local)}`;
}

export function draftForSlot(day: number, startMin: number, endMin: number): EventDraft {
  const key = dayKeyOf(day);
  return {
    kind: "event",
    label: PERSONAL_LABEL,
    title: "",
    description: "",
    allDay: false,
    startDate: key,
    endDate: key,
    startTime: minutesToHHMM(startMin),
    endTime: minutesToHHMM(Math.min(endMin, 24 * 60 - 1)),
  };
}

export function draftForAllDay(startDay: number, endDay: number = startDay): EventDraft {
  return {
    kind: "event",
    label: PERSONAL_LABEL,
    title: "",
    description: "",
    allDay: true,
    startDate: dayKeyOf(startDay),
    endDate: dayKeyOf(endDay),
    startTime: "09:00",
    endTime: "10:00",
  };
}

export function draftFromItem(it: CalendarItem): EventDraft {
  const kind = kindOf(it.task);
  const description = userDescription(it.task);
  const label = labelOf(it.task);
  if (it.allDay) {
    return { ...draftForAllDay(it.startDay, it.endDay), kind, label, title: it.task.title, description };
  }
  return {
    kind,
    label,
    title: it.task.title,
    description,
    allDay: false,
    startDate: dayKeyOf(it.startDay),
    // Not endDay: an item ending at 24:00 is stored as 00:00 of the next date.
    endDate: dayKeyOf(dayIndexOf(it.end!)),
    startTime: formatHHMM(it.start!),
    endTime: formatHHMM(it.end!),
  };
}

function formatHHMM(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Validation message, or null when the draft can be saved. */
export function validateDraft(d: EventDraft): string | null {
  if (!d.startDate || !d.endDate) return "日付を入力してください";
  if (d.endDate < d.startDate) return "終了日は開始日以降にしてください";
  if (!d.allDay && d.endDate === d.startDate && hhmmToMinutes(d.endTime) <= hhmmToMinutes(d.startTime)) {
    return "終了時刻は開始時刻より後にしてください";
  }
  return null;
}

/** The task-service date pair for a draft. */
export function draftToDates(d: EventDraft): { startAt: string; dueAt: string } {
  if (d.allDay) {
    return { startAt: `${d.startDate}T00:00:00.000Z`, dueAt: `${d.endDate}T00:00:00.000Z` };
  }
  return { startAt: localIso(d.startDate, d.startTime), dueAt: localIso(d.endDate, d.endTime) };
}

// ── drag & drop (move / resize, Google's rules) ─────────────────────────────

/** What is under the pointer: a time grid slot, the 終日 lane, or a 月 cell. */
export type DropTarget =
  | { kind: "timed"; day: number; /** minutes from local midnight, unsnapped */ minute: number }
  | { kind: "allday"; day: number }
  | { kind: "day"; day: number };

export interface ItemDrag {
  item: CalendarItem;
  mode: "move" | "resize";
  /** The day grabbed: multi-day items keep this day under the pointer. */
  fromDay: number;
  /** Timed grid only: minutes between the item's start and the grab point. */
  grabMinute: number;
}

export type ItemDates = Pick<task.Task, "startAt" | "dueAt">;

const snapMinutes = (m: number) => Math.round(m / SNAP_MINUTES) * SNAP_MINUTES;
const DAY_MINUTES = 24 * 60;
/** A dropped 終日 item takes this long, like Google. */
const DEFAULT_TIMED_MINUTES = 60;
/** drive-share-service DURATION_MAX: a longer meeting is refused. */
const MEETING_MAX_MINUTES = 720;

/** Local wall-clock instant, `minute` minutes after midnight of `day` (may pass 24:00). */
function atMinute(day: number, minute: number): Date {
  const d = dateOfDay(day);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, minute);
}

/** The timed ISO form: with the local offset, so it can never read as 終日 (see the header). */
function timedIso(d: Date): string {
  return `${dayKeyOf(dayIndexOf(d))}T${formatHHMM(d)}:00${offsetFor(d)}`;
}

function timedDates(start: Date, durationMs: number): ItemDates {
  return { startAt: timedIso(start), dueAt: timedIso(new Date(start.getTime() + durationMs)) };
}

function allDayDates(startDay: number, endDay: number): ItemDates {
  return draftToDates(draftForAllDay(startDay, endDay));
}

/** The stored duration: `end` is padded for drawing and would stretch a short item on save. */
function storedDurationMs(it: CalendarItem): number {
  const s = parse(it.task.startAt);
  const e = parse(it.task.dueAt);
  return s && e && e > s ? e.getTime() - s.getTime() : it.end!.getTime() - it.start!.getTime();
}

function movedDates(drag: ItemDrag, target: DropTarget): ItemDates | null {
  const { item, fromDay, grabMinute } = drag;
  const delta = target.day - fromDay;
  if (item.allDay) {
    if (target.kind === "timed") {
      const minute = Math.min(DAY_MINUTES - DEFAULT_TIMED_MINUTES, snapMinutes(target.minute));
      return timedDates(atMinute(target.day, minute), DEFAULT_TIMED_MINUTES * MS_PER_MIN);
    }
    return allDayDates(item.startDay + delta, item.endDay + delta);
  }
  const start = item.start!;
  const duration = storedDurationMs(item);
  const startMinute = minutesInDay(start, item.startDay);
  // Items crossing midnight live in the 終日 lane: they only ever shift by whole days.
  if (item.startDay !== item.endDay) return timedDates(atMinute(item.startDay + delta, startMinute), duration);
  if (target.kind === "day") return timedDates(atMinute(target.day, startMinute), duration);
  if (target.kind === "allday") return isMeetingTask(item.task) ? null : allDayDates(target.day, target.day);
  const latest = DAY_MINUTES - Math.ceil(duration / MS_PER_MIN);
  const minute = Math.max(0, Math.min(latest, snapMinutes(target.minute - grabMinute)));
  return timedDates(atMinute(target.day, minute), duration);
}

function resizedDates({ item }: ItemDrag, target: DropTarget): ItemDates | null {
  if (item.allDay) return allDayDates(item.startDay, Math.max(item.startDay, target.day));
  if (target.kind !== "timed" || item.startDay !== item.endDay) return null;
  const startMinute = minutesInDay(item.start!, item.startDay);
  const longest = isMeetingTask(item.task) ? startMinute + MEETING_MAX_MINUTES : DAY_MINUTES;
  // Not below the shortest drawn block: a shorter one would show a time it does not have.
  const end = Math.max(startMinute + MIN_TIMED_MINUTES, Math.min(longest, DAY_MINUTES, snapMinutes(target.minute)));
  return timedDates(item.start!, (end - startMinute) * MS_PER_MIN);
}

/** The dates a drag ends on, or null when this target cannot take the item. */
export function datesAfterDrag(drag: ItemDrag, target: DropTarget): ItemDates | null {
  return drag.mode === "move" ? movedDates(drag, target) : resizedDates(drag, target);
}

/** What a drag writes: the dates, plus the kind tag when they alone would turn a 予定 saved before
 *  kinds existed into a タスク (a 予定 with only 終日 dates needs the tag, see encodeDescription). */
export function dragPatch(it: CalendarItem, dates: ItemDates): ItemDates & { description?: string } {
  if (isScheduleTask({ ...it.task, ...dates })) return dates;
  return { ...dates, description: encodeDescription(draftFromItem(it)) };
}

/** True when the dates describe the instant(s) the item already has. */
export function sameDates(t: ItemDates, dates: ItemDates): boolean {
  const same = (a: string | null | undefined, b: string | null | undefined) => (a && b ? Date.parse(a) === Date.parse(b) : a === b);
  return same(t.startAt, dates.startAt) && same(t.dueAt, dates.dueAt);
}

/** Every 15 minutes, for the time pickers. */
export const TIME_OPTIONS: string[] = Array.from({ length: 96 }, (_, i) => minutesToHHMM(i * 15));
