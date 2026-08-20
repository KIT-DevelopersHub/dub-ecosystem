// Shared JST date/time formatting for the event hub. Kept tiny and dependency-free
// (Intl only) so both the detail hub and the featured landing hero read dates the
// same way. `null`/unparseable inputs render as an explicit "未定" rather than a blank.

const DATE_FMT = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Tokyo",
});
const TIME_FMT = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Tokyo",
});

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "2026年8月5日(火)" — date only, JST. */
export function formatDate(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? DATE_FMT.format(d) : "未定";
}

/** "2026年8月5日(火) 10:00" — date + time, JST. */
export function formatDateTime(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? `${DATE_FMT.format(d)} ${TIME_FMT.format(d)}` : "未定";
}

/**
 * A human 日程 range for the hero. Same-day ranges collapse to a single date with a
 * start–end time window; multi-day ranges show both endpoints; an open end shows just
 * the start; no start at all is "日程未定".
 */
export function formatDateRange(startIso: string | null | undefined, endIso: string | null | undefined): string {
  const s = parse(startIso);
  const e = parse(endIso);
  if (!s) return "日程未定";
  if (!e) return formatDateTime(startIso);
  const sameDay = DATE_FMT.format(s) === DATE_FMT.format(e);
  if (sameDay) return `${DATE_FMT.format(s)} ${TIME_FMT.format(s)}〜${TIME_FMT.format(e)}`;
  return `${formatDateTime(startIso)} 〜 ${formatDateTime(endIso)}`;
}
