// Task notification text helpers (T-1872). Pure functions: the task title rides on the event
// payload (optional — events queued before the field existed have none), the due date is shown
// in JST, and the body carries a link to the task screen so a mail reader can open it.

/** Public web origin of the app shell used for links in message bodies. */
export const APP_WEB_ORIGIN = "https://dub-fe2-app-shell.developershub-site.workers.dev";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** ISO datetime → "YYYY-MM-DD HH:mm JST". Unparseable input is returned unchanged. */
export function formatJst(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const s = new Date(ms + JST_OFFSET_MS).toISOString(); // shifted: read the UTC fields as JST
  return `${s.slice(0, 10)} ${s.slice(11, 16)} JST`;
}

/** fe2 route of a task: the event's task screen when linked, otherwise the viewer's own tasks. */
export function taskUrl(taskId: string, eventId?: string): string {
  return eventId
    ? `${APP_WEB_ORIGIN}/events/${encodeURIComponent(eventId)}/tasks/${encodeURIComponent(taskId)}`
    : `${APP_WEB_ORIGIN}/me/tasks`;
}

/** "Prefix: title" when a title is known, else the bare prefix (old queued events). */
export function withTitle(prefix: string, title: string | undefined): string {
  const t = title?.trim();
  return t ? `${prefix}: ${t}` : prefix;
}

/** Body lines: task name, optional JST due, link. */
export function taskBody(p: { taskId: string; eventId?: string; title?: string }, dueAt?: string): string {
  const lines: string[] = [];
  if (p.title?.trim()) lines.push(`Task: ${p.title.trim()}`);
  if (dueAt) lines.push(`Due: ${formatJst(dueAt)}`);
  lines.push(`Open: ${taskUrl(p.taskId, p.eventId)}`);
  return lines.join("\n");
}
