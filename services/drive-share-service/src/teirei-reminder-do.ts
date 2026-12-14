// TeireiReminderDO — 定例 Meeting の当日 12:00 (JST) のリマインドを投稿するアラーム。cron ではない
// (Workers Free の cron は上限いっぱい。DO のアラームは数えない)。毎日 12:00 (JST) に 1 回起き、今日が当日の
// 定例のうち未送信のものを送る (teirei-reminder.ts の runDue)。一時的な失敗が残る間は 10 分おきにやり直す
// (定例が始まるまで。runDue が始まったあとは送らない)。
// 設定を保存した時・MeetingSyncDO の毎時の周回から kick され、アラームが無い・過ぎたままの時だけ張り直す
// (過ぎたアラームを放置しない: usage-meter はそれで止まった)。
import type { DurableObjectState } from "@cloudflare/workers-types";
import { buildReminderService } from "./teirei-reminder-wiring";
import { REMINDER_HOUR_JST } from "./teirei-reminder";
import type { Env } from "./env";

const RETRY_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const JST_MS = 9 * 60 * 60 * 1000;

/** `nowMs` より後で最初の 12:00 (JST) の時刻 (ms)。 */
export function nextNoonJst(nowMs: number): number {
  const jstDayStart = Math.floor((nowMs + JST_MS) / DAY_MS) * DAY_MS - JST_MS;
  const today = jstDayStart + REMINDER_HOUR_JST * 3_600_000;
  return today > nowMs ? today : today + DAY_MS;
}

export class TeireiReminderDO {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(): Promise<Response> {
    const alarmAt = await this.ensureAlarm();
    return new Response(JSON.stringify({ ok: true, alarmAt }), { headers: { "content-type": "application/json" } });
  }

  async ensureAlarm(): Promise<number> {
    const pending = await this.state.storage.getAlarm();
    const now = Date.now();
    if (pending !== null && pending > now) return pending;
    const at = nextNoonJst(now);
    await this.state.storage.setAlarm(at);
    return at;
  }

  async alarm(): Promise<void> {
    // 次の日の分を先に張る: 途中で落ちても毎日の周回は続く。
    await this.state.storage.setAlarm(nextNoonJst(Date.now()));
    try {
      const r = await (await buildReminderService(this.env)).runDue();
      console.log(JSON.stringify({ service: "drive-share-service", event: "teirei_reminder_alarm", sent: r.sent, failed: r.failed, retry: r.retry }));
      if (r.retry) await this.state.storage.setAlarm(Math.min(Date.now() + RETRY_MS, nextNoonJst(Date.now())));
    } catch (err) {
      console.warn(JSON.stringify({ service: "drive-share-service", event: "teirei_reminder_alarm_failed", message: err instanceof Error ? err.message : String(err) }));
      await this.state.storage.setAlarm(Math.min(Date.now() + RETRY_MS, nextNoonJst(Date.now())));
    }
  }
}
