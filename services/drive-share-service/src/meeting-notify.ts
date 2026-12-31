// カレンダー > ミーティングの通知 (作成・日時/タイトルの変更・中止) → 受信箱 → モバイル push。
//
// 出し方: `notification.requested` (notification の lane B。type は自由な文字列) を、この service が
// 既に持っている D1 (free は dub-core) の freeq_outbox にトピック `evt.notification` で書く。
// freeq-drain が dub-notification-service の /internal/events-async へ届け、受信箱 (in_app) に入ると
// ingest の withInboxPush で push も付く。新しい binding・migration・secret は要らない。
//
// 通知は付け足し: 失敗してもミーティングの作成・変更・削除は失敗させない (呼ぶ側が握りつぶして log する)。
import type { D1Database } from "@cloudflare/workers-types";
import { createEvent, type NotificationRequestedPayload } from "@dub/events";
import { enqueue } from "@dub/freeq";

export const MEETING_NOTIFY_TYPES = {
  created: "meeting.created",
  updated: "meeting.updated",
  cancelled: "meeting.cancelled",
} as const;

export type MeetingNoticeKind = keyof typeof MEETING_NOTIFY_TYPES;

export interface MeetingNotice {
  kind: MeetingNoticeKind;
  title: string;
  /** UTC ISO。繰り返しは最初の回の開始。 */
  startsAt: string;
  durationMinutes: number;
  /** 受け取る人 (重複・null は除く。操作した本人は呼ぶ側で除く)。 */
  recipientIds: readonly (string | null)[];
  /** 操作した人 (null = システム)。 */
  actorId: string | null;
  requestId: string;
}

export interface MeetingNotifier {
  notify(notice: MeetingNotice): Promise<void>;
}

/** "12/31(水) 19:00〜20:00" (日本時間)。 */
export function formatMeetingWhen(startsAt: string, durationMinutes: number): string {
  const start = new Date(startsAt);
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const day = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", weekday: "short" }).format(start);
  const hm = (d: Date) => new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return `${day.replace(/\s/g, "")} ${hm(start)}〜${hm(end)}`;
}

const HEAD: Record<MeetingNoticeKind, string> = {
  created: "ミーティングが追加されました",
  updated: "ミーティングが変更されました",
  cancelled: "ミーティングが中止されました",
};

/** 通知の中身。本文は 1 行目に日時 (繰り返しは「ほか」)、タイトルは見出しに入れる。 */
export function buildMeetingNotification(n: Pick<MeetingNotice, "kind" | "title" | "startsAt" | "durationMinutes" | "recipientIds">): NotificationRequestedPayload {
  const ids = [...new Set(n.recipientIds.filter((x): x is string => typeof x === "string" && x !== ""))];
  return {
    type: MEETING_NOTIFY_TYPES[n.kind],
    recipientIds: ids as NotificationRequestedPayload["recipientIds"],
    title: `${HEAD[n.kind]}: ${n.title}`,
    body: formatMeetingWhen(n.startsAt, n.durationMinutes),
  };
}

/** 宛先から操作した本人を除く (自分の操作を通知で知らされないように)。 */
export function withoutActor(ids: readonly (string | null)[], actorId: string | null | undefined): string[] {
  return [...new Set(ids.filter((x): x is string => typeof x === "string" && x !== "" && x !== actorId))];
}

export type EnqueueFn = (db: D1Database, topic: string, payload: unknown) => Promise<unknown>;

export const NOTIFICATION_TOPIC = "evt.notification";

/** freeq_outbox へ書く通知。宛先が空なら何も書かない。 */
export function createOutboxMeetingNotifier(db: D1Database, enqueueFn: EnqueueFn = enqueue): MeetingNotifier {
  return {
    async notify(n) {
      const payload = buildMeetingNotification(n);
      if (payload.recipientIds.length === 0) return;
      const envelope = createEvent("notification.requested", payload, { requestId: n.requestId, actorId: n.actorId });
      await enqueueFn(db, NOTIFICATION_TOPIC, envelope);
    },
  };
}
