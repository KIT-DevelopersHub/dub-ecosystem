// Shared presentation + date helpers for the create modal and detail panel.
import type { common, task } from "@dub/types";

export const STATUS_LABEL: Record<task.TaskStatus, string> = {
  todo: "未着手",
  in_progress: "進行中",
  blocked: "ブロック",
  done: "完了",
  cancelled: "中止",
};

export const PRIORITY_LABEL: Record<task.TaskPriority, string> = {
  low: "低",
  medium: "中",
  high: "高",
  urgent: "緊急",
};

/** <input type="date"> value (yyyy-mm-dd) -> ISODateTime at UTC midnight, or null. */
export function isoFromDateInput(date: string | null): common.ISODateTime | null {
  if (!date) return null;
  return `${date}T00:00:00.000Z`;
}

/** ISODateTime -> <input type="date"> value (yyyy-mm-dd), or null. */
export function dateInputFromIso(iso: common.ISODateTime | null): string | null {
  if (!iso) return null;
  return iso.slice(0, 10);
}

/** Today as an <input type="date"> value (yyyy-mm-dd). LOCAL date to match the
 *  DateField's own "今日" button (getFullYear/Month/Date). New-task modals seed
 *  開始日/終了日 with this so a freshly opened create form starts on today. */
export function todayDateInput(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
