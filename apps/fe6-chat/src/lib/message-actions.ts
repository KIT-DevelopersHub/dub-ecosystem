/// <reference lib="dom" />
// Pure helpers behind the Slack-style message action bar / その他 menu:
//  - frequent reactions (local usage counts -> the 3 quick-reaction buttons)
//  - reminder presets (20分後 / 1時間後 / 3時間後 / 明日)
//  - deep links to one message (copy link / open from a link)
// Emoji usage is a UI preference (no message content), so it may live in localStorage.
import type { common } from "@dub/types";

export const DEFAULT_QUICK_REACTIONS: readonly string[] = ["👍", "🎉", "✅"];
const USAGE_KEY = "fe6.chat.reactionUsage";
const USAGE_MAX_ENTRIES = 50;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
export type ReactionUsage = Record<string, { count: number; lastUsed: number }>;

function local(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadReactionUsage(store: StorageLike | null = local()): ReactionUsage {
  try {
    const raw = store?.getItem(USAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as ReactionUsage) : {};
  } catch {
    return {};
  }
}

/** Count one use of `emoji`; keeps the most-used entries only. Returns the new usage. */
export function recordReactionUsage(emoji: string, now = Date.now(), store: StorageLike | null = local()): ReactionUsage {
  const usage = loadReactionUsage(store);
  const prev = usage[emoji];
  usage[emoji] = { count: (prev?.count ?? 0) + 1, lastUsed: now };
  const kept = Object.entries(usage)
    .sort(([, a], [, b]) => b.count - a.count || b.lastUsed - a.lastUsed)
    .slice(0, USAGE_MAX_ENTRIES);
  const next = Object.fromEntries(kept);
  try {
    store?.setItem(USAGE_KEY, JSON.stringify(next));
  } catch {
    // quota / disabled storage: the bar just falls back to the defaults
  }
  return next;
}

/** Top `n` by count (ties: most recent), padded with the defaults. */
export function topReactions(usage: ReactionUsage, n = 3): string[] {
  const ranked = Object.entries(usage)
    .sort(([, a], [, b]) => b.count - a.count || b.lastUsed - a.lastUsed)
    .map(([emoji]) => emoji);
  const out: string[] = [];
  for (const e of [...ranked, ...DEFAULT_QUICK_REACTIONS]) {
    if (!out.includes(e)) out.push(e);
    if (out.length === n) break;
  }
  return out;
}

export interface ReminderPreset {
  id: "20m" | "1h" | "3h" | "tomorrow";
  label: string;
  at: (now: Date) => Date;
}

/** Slack's 「リマインダーを追加する」 choices. 明日 = tomorrow 9:00 local time. */
export const REMINDER_PRESETS: readonly ReminderPreset[] = [
  { id: "20m", label: "20分後", at: (now) => new Date(now.getTime() + 20 * 60_000) },
  { id: "1h", label: "1時間後", at: (now) => new Date(now.getTime() + 60 * 60_000) },
  { id: "3h", label: "3時間後", at: (now) => new Date(now.getTime() + 3 * 60 * 60_000) },
  {
    id: "tomorrow",
    label: "明日",
    at: (now) => {
      const d = new Date(now);
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d;
    },
  },
];

/** "10/19(日) 15:30" — short local label for a reminder time. */
export function formatRemindAt(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });
  const time = d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  return `${day} ${time}`;
}

export interface MessageLinkTarget {
  channelId: common.ChannelId;
  messageId: common.MessageId;
  /** Set for a thread reply: the root to open in the thread pane. */
  threadRootId?: common.MessageId;
}

/** Deep link to one message: /chat/channels/<channel>?message=<id>[&thread=<root>]. */
export function buildMessageLink(origin: string, t: MessageLinkTarget): string {
  const params = new URLSearchParams({ message: t.messageId });
  if (t.threadRootId) params.set("thread", t.threadRootId);
  return `${origin}/chat/channels/${encodeURIComponent(t.channelId)}?${params.toString()}`;
}

/** The message focus a deep link asks for (query part only; the channel comes from the path). */
export function parseMessageFocus(search: string): { messageId: common.MessageId; threadRootId?: common.MessageId } | null {
  const params = new URLSearchParams(search);
  const messageId = params.get("message");
  if (!messageId) return null;
  const thread = params.get("thread");
  return thread ? { messageId, threadRootId: thread } : { messageId };
}

/** Write text to the clipboard. Resolves false when the browser refuses. */
export async function copyToClipboard(text: string): Promise<boolean> {
  const clipboard = globalThis.navigator?.clipboard;
  if (clipboard) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // permission denied: try the legacy path below
    }
  }
  const doc = globalThis.document;
  if (!doc) return false;
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  doc.body.appendChild(area);
  area.select();
  try {
    return doc.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
