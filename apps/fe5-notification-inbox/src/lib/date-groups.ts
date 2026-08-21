// P03 可読性: bucket inbox items (newest-first) into date sections
// (今日 / 昨日 / 今週 / それ以前) so the flat stream gets scannable headers.
// Pure + `now`-injectable for deterministic tests. Local calendar days.

import type { InboxItem } from "../contracts/notification-api";

export type DateGroupLabel = "今日" | "昨日" | "今週" | "それ以前";

export interface DateGroup {
  label: DateGroupLabel;
  items: InboxItem[];
}

const DAY_MS = 86_400_000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Bucket one ISO timestamp relative to `now` (local time). */
export function dateGroupOf(iso: string, now: number = Date.now()): DateGroupLabel {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "それ以前";
  const today0 = startOfDay(now);
  if (then >= today0) return "今日";
  if (then >= today0 - DAY_MS) return "昨日";
  // Monday-start week. getDay(): 0=Sun … 6=Sat → days since Monday.
  const daysSinceMon = (new Date(today0).getDay() + 6) % 7;
  const weekStart = today0 - daysSinceMon * DAY_MS;
  if (then >= weekStart) return "今週";
  return "それ以前";
}

const ORDER: readonly DateGroupLabel[] = ["今日", "昨日", "今週", "それ以前"];

/**
 * Group items (assumed newest-first) into ordered date sections. Empty sections
 * are omitted; within a section the incoming order is preserved.
 */
export function groupByDate(items: InboxItem[], now: number = Date.now()): DateGroup[] {
  const buckets = new Map<DateGroupLabel, InboxItem[]>();
  for (const item of items) {
    const label = dateGroupOf(item.createdAt, now);
    const arr = buckets.get(label);
    if (arr) arr.push(item);
    else buckets.set(label, [item]);
  }
  return ORDER.filter((l) => buckets.has(l)).map((label) => ({
    label,
    items: buckets.get(label) as InboxItem[],
  }));
}
