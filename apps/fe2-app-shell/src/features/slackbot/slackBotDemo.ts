// Slack bot の demo (VITE_DEMO): chat-service /chat/events/:eventId/slack-bots をメモリで真似る。実 Slack には送らない。
// ボットはイベントごと (見本は evt_1 = 北陸ITカンファレンス 2026 に 1 件)。
// 検査・差し込みは本物と同じ @dub/types slackBot を使う。#secret (非公開・ボット未参加) は送信失敗の見本。
import { slackBot } from "@dub/types";

const CHANNELS_PATH = "/api/v1/chat/slack-bots/channels";
const EVENT_BOTS = /^\/api\/v1\/chat\/events\/([^/]+)\/slack-bots(?:\/([^/]+))?(\/send)?$/;

const CHANNELS: slackBot.SlackBotChannel[] = [
  { id: "C0DEMOANN", name: "announce", isPrivate: false, isMember: true },
  { id: "C0DEMOGEN", name: "general", isPrivate: false, isMember: true },
  { id: "C0DEMOREC", name: "shinkan-2027", isPrivate: false, isMember: false },
  { id: "G0DEMOSEC", name: "secret", isPrivate: true, isMember: false },
];

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function createSlackBotDemoStore(me: () => { id: string }) {
  const now = new Date().toISOString();
  const bots: slackBot.SlackBot[] = [
    {
      id: "sbot_demo_1",
      eventId: "evt_1",
      name: "新歓告知ボット",
      channelId: "C0DEMOREC",
      channelName: "shinkan-2027",
      message: "新入生のみなさん、DevelopersHub の新歓イベントを準備中です！日程が決まったらここでお知らせします。",
      version: 1,
      lastSentAt: null,
      lastSendError: null,
      createdBy: "usr_demo",
      createdAt: now,
      updatedAt: now,
    },
  ];
  let seq = 1;

  function validation(errors: slackBot.SlackBotFieldError[]): Response {
    return json({ error: { code: "VALIDATION_FAILED", message: "Validation failed", details: errors } }, 400);
  }

  function handle(method: string, pathname: string, body: unknown): Response | null {
    if (pathname === CHANNELS_PATH && method === "GET") return json({ items: CHANNELS } satisfies slackBot.ListSlackBotChannelsResponse);
    const m = pathname.match(EVENT_BOTS);
    if (!m) return null;
    const eventId = decodeURIComponent(m[1]!);
    const botId = m[2] === undefined ? null : decodeURIComponent(m[2]);
    if (botId === null) {
      if (m[3]) return null;
      if (method === "GET") return json({ items: bots.filter((b) => b.eventId === eventId), configured: true } satisfies slackBot.ListSlackBotsResponse);
      if (method !== "POST") return null;
      const parsed = slackBot.parseSlackBotInput(body);
      if (!parsed.ok) return validation(parsed.errors);
      const at = new Date().toISOString();
      const bot: slackBot.SlackBot = { ...parsed.value, eventId, id: `sbot_demo_${++seq}`, version: 1, lastSentAt: null, lastSendError: null, createdBy: me().id, createdAt: at, updatedAt: at };
      bots.unshift(bot);
      return json(bot, 201);
    }
    const idx = bots.findIndex((b) => b.id === botId && b.eventId === eventId);
    if (idx < 0) return json({ error: { code: "NOT_FOUND", message: "slack_bot not found" } }, 404);
    const cur = bots[idx]!;
    if (m[3]) {
      if (method !== "POST") return null;
      const channel = CHANNELS.find((c) => c.id === cur.channelId);
      if (channel?.isPrivate && !channel.isMember) {
        const error = { code: "not_in_channel", message: slackBot.slackBotErrorMessage("not_in_channel") };
        bots[idx] = { ...cur, lastSendError: error };
        return json({ ok: false, bot: bots[idx]!, error } satisfies slackBot.SendSlackBotResponse);
      }
      if (channel && !channel.isMember) channel.isMember = true; // 公開チャンネルは自動で参加
      bots[idx] = { ...cur, lastSentAt: new Date().toISOString(), lastSendError: null };
      return json({ ok: true, bot: bots[idx]!, slackTs: `${Date.now() / 1000}` } satisfies slackBot.SendSlackBotResponse);
    }
    if (method === "PUT") {
      const b = (body ?? {}) as { expectedVersion?: number };
      if (b.expectedVersion !== cur.version) return json({ error: { code: "SLACK_BOT_VERSION_CONFLICT", message: "conflict" } }, 409);
      const parsed = slackBot.parseSlackBotInput(body);
      if (!parsed.ok) return validation(parsed.errors);
      bots[idx] = { ...cur, ...parsed.value, version: cur.version + 1, updatedAt: new Date().toISOString() };
      return json(bots[idx]);
    }
    if (method === "DELETE") {
      bots.splice(idx, 1);
      return json(null, 204);
    }
    return null;
  }

  return { handle };
}
