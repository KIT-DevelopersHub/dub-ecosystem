// Slack bot アプリ (/chat/events/:eventId/slack-bots): イベントの中のアプリ。ボットは開いているイベントに属し
// (event_id はパスで決まり、作成後は変えない)、Dub の Slack ボットで決まったチャンネルに定型メッセージを送る。
// どのイベントのボットかは行の event_id で絞る。そのイベントを呼び手が読めるかは app.ts が event-service に
// 聞いてから来る (読めない・無いイベントは 404)。
//
// 送信は chat-service の SLACK_BOT_TOKEN (Worker secret・Slack 取り込みと同じ LMB ボット) で行う。
// ボットごとに Slack App を作らず、1 つの App を共有して「ボット」= 投稿先・本文・表示名の設定にする
// (トークンは 1 本だけ・ここにも D1 にも画面にも出さない)。表示名は chat.postMessage の username
// (chat:write.customize がある時だけ Slack が反映する)。
//
// Slack 側の失敗 (未参加・権限不足など) は 200 + ok:false で返し、行の last_error_* に残す。
// 公開チャンネルで not_in_channel なら 1 回だけ参加してから送り直す。
import type { D1Database } from "@cloudflare/workers-types";
import { errors } from "@dub/errors";
import { slackBot } from "@dub/types";
import { type SlackClient, SlackApiError } from "@dub/slack-import";

export interface SlackBotsDeps {
  db: D1Database;
  /** null when SLACK_BOT_TOKEN is not configured (send / channels answer 412). */
  slack: SlackClient | null;
  orgId: string;
  now: () => string;
  newId: () => string;
  /** ボットのイベントの名前 ({イベント名} の差し込み用)。読めなければ null。 */
  eventTitle: (eventId: string, requestId: string, userId: string) => Promise<string | null>;
}

interface BotRow {
  id: string;
  org_id: string;
  name: string;
  slack_channel_id: string;
  slack_channel_name: string;
  event_id: string;
  message: string;
  version: number;
  last_sent_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

function toWire(r: BotRow): slackBot.SlackBot {
  return {
    id: r.id,
    name: r.name,
    channelId: r.slack_channel_id,
    channelName: r.slack_channel_name,
    eventId: r.event_id,
    message: r.message,
    version: r.version,
    lastSentAt: r.last_sent_at,
    lastSendError: r.last_error_code ? { code: r.last_error_code, message: r.last_error_message ?? slackBot.slackBotErrorMessage(r.last_error_code) } : null,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function parseOrThrow(body: unknown): slackBot.SlackBotSettings {
  const parsed = slackBot.parseSlackBotInput(body);
  if (!parsed.ok) throw errors.validationFailed(parsed.errors.map((e) => ({ field: e.field, reason: e.reason })));
  return parsed.value;
}

export class SlackBots {
  constructor(private readonly deps: SlackBotsDeps) {}

  get configured(): boolean {
    return this.deps.slack !== null;
  }

  private requireSlack(): SlackClient {
    if (!this.deps.slack) throw errors.preconditionFailed("slack_bot_not_configured: SLACK_BOT_TOKEN is not set on chat-service");
    return this.deps.slack;
  }

  private async load(eventId: string, id: string): Promise<BotRow> {
    const row = await this.deps.db
      .prepare("SELECT * FROM chat_slack_bots WHERE id = ? AND org_id = ? AND event_id = ?")
      .bind(id, this.deps.orgId, eventId)
      .first<BotRow>();
    if (!row) throw errors.notFound("slack_bot", id);
    return row;
  }

  async list(eventId: string): Promise<slackBot.ListSlackBotsResponse> {
    const res = await this.deps.db
      .prepare("SELECT * FROM chat_slack_bots WHERE org_id = ? AND event_id = ? ORDER BY created_at DESC, id DESC")
      .bind(this.deps.orgId, eventId)
      .all<BotRow>();
    return { items: (res.results ?? []).map(toWire), configured: this.configured };
  }

  async channels(): Promise<slackBot.ListSlackBotChannelsResponse> {
    const slack = this.requireSlack();
    let all;
    try {
      all = await slack.listChannels();
    } catch (err) {
      if (err instanceof SlackApiError) throw errors.preconditionFailed(slackBot.slackBotErrorMessage(err.slackError));
      throw err;
    }
    const items = all
      .filter((c) => !c.is_archived)
      .map((c) => ({ id: c.id, name: c.name, isPrivate: !!c.is_private, isMember: !!c.is_member }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { items };
  }

  async create(eventId: string, body: unknown, userId: string): Promise<slackBot.SlackBot> {
    const v = parseOrThrow(body);
    const now = this.deps.now();
    const row: BotRow = {
      id: this.deps.newId(),
      org_id: this.deps.orgId,
      name: v.name,
      slack_channel_id: v.channelId,
      slack_channel_name: v.channelName,
      event_id: eventId,
      message: v.message,
      version: 1,
      last_sent_at: null,
      last_error_code: null,
      last_error_message: null,
      created_by: userId,
      created_at: now,
      updated_at: now,
    };
    await this.deps.db
      .prepare(
        `INSERT INTO chat_slack_bots (id, org_id, name, slack_channel_id, slack_channel_name, event_id, message, version, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .bind(row.id, row.org_id, row.name, row.slack_channel_id, row.slack_channel_name, row.event_id, row.message, row.created_by, now, now)
      .run();
    return toWire(row);
  }

  async update(eventId: string, id: string, body: unknown): Promise<slackBot.SlackBot> {
    const expected = (body as { expectedVersion?: unknown } | null)?.expectedVersion;
    if (typeof expected !== "number" || !Number.isInteger(expected)) throw errors.validationFailed([{ field: "expectedVersion", reason: "required" }]);
    const v = parseOrThrow(body);
    const now = this.deps.now();
    const res = await this.deps.db
      .prepare(
        `UPDATE chat_slack_bots SET name = ?, slack_channel_id = ?, slack_channel_name = ?, message = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND org_id = ? AND event_id = ? AND version = ?`,
      )
      .bind(v.name, v.channelId, v.channelName, v.message, now, id, this.deps.orgId, eventId, expected)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      await this.load(eventId, id); // 404 when it is gone (or belongs to another event)
      throw errors.conflict("SLACK_BOT_VERSION_CONFLICT");
    }
    return toWire(await this.load(eventId, id));
  }

  async remove(eventId: string, id: string): Promise<void> {
    const res = await this.deps.db
      .prepare("DELETE FROM chat_slack_bots WHERE id = ? AND org_id = ? AND event_id = ?")
      .bind(id, this.deps.orgId, eventId)
      .run();
    if ((res.meta?.changes ?? 0) === 0) throw errors.notFound("slack_bot", id);
  }

  /**
   * ほかのサービス (drive-share-service の定例リマインドなど) が決まった文を 1 件投稿する。ボットの行は使わない。
   * 公開チャンネルは参加してから 1 回だけ送り直す。Slack の失敗は ok:false で返す (トークンの値は決して返さない)。
   */
  async postPlain(channelId: string, text: string, username?: string): Promise<{ ok: true; ts: string } | { ok: false; error: { code: string; message: string } }> {
    const slack = this.requireSlack();
    const post = () => slack.postMessage(channelId, text, username ? { username } : {});
    try {
      try {
        return { ok: true, ts: (await post()).ts };
      } catch (err) {
        if (!(err instanceof SlackApiError) || err.slackError !== "not_in_channel" || channelId.startsWith("G")) throw err;
        await slack.joinChannel(channelId);
        return { ok: true, ts: (await post()).ts };
      }
    } catch (err) {
      if (!(err instanceof SlackApiError)) throw err;
      return { ok: false, error: { code: err.slackError, message: slackBot.slackBotErrorMessage(err.slackError) } };
    }
  }

  /** 今送る。Slack の失敗は ok:false で返し、行に残す (トークンの値は決して返さない)。 */
  async send(eventId: string, id: string, requestId: string, userId: string): Promise<slackBot.SendSlackBotResponse> {
    const slack = this.requireSlack();
    const row = await this.load(eventId, id);
    const eventTitle = await this.deps.eventTitle(row.event_id, requestId, userId);
    const text = slackBot.renderSlackBotMessage(row.message, { eventTitle });
    const post = () => slack.postMessage(row.slack_channel_id, text, { username: row.name });
    const now = this.deps.now();
    try {
      let ts: string;
      try {
        ts = (await post()).ts;
      } catch (err) {
        // 公開チャンネルは参加してから 1 回だけ送り直す (非公開は招待が要るのでそのまま失敗)。
        if (!(err instanceof SlackApiError) || err.slackError !== "not_in_channel" || row.slack_channel_id.startsWith("G")) throw err;
        await slack.joinChannel(row.slack_channel_id);
        ts = (await post()).ts;
      }
      await this.deps.db
        .prepare("UPDATE chat_slack_bots SET last_sent_at = ?, last_error_code = NULL, last_error_message = NULL WHERE id = ? AND org_id = ?")
        .bind(now, id, this.deps.orgId)
        .run();
      return { ok: true, bot: toWire({ ...row, last_sent_at: now, last_error_code: null, last_error_message: null }), slackTs: ts };
    } catch (err) {
      if (!(err instanceof SlackApiError)) throw err;
      const error = { code: err.slackError, message: slackBot.slackBotErrorMessage(err.slackError) };
      await this.deps.db
        .prepare("UPDATE chat_slack_bots SET last_error_code = ?, last_error_message = ? WHERE id = ? AND org_id = ?")
        .bind(error.code, error.message, id, this.deps.orgId)
        .run();
      return { ok: false, bot: toWire({ ...row, last_error_code: error.code, last_error_message: error.message }), error };
    }
  }
}
