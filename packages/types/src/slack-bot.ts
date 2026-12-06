// Slack bot アプリ (chat-service /chat/events/:eventId/slack-bots)。イベントの中のアプリで、ボットは開いている
// イベントに属する (イベント > アプリ)。Dub の Slack ボット (chat-service の SLACK_BOT_TOKEN) で決まったチャンネルに
// 定型メッセージを送る「ボット」を作る・編集する・今送る。投稿先の候補 (GET /chat/slack-bots/channels) だけは
// Slack ワークスペース単位なのでイベントの外。
// 入力の検査・本文の差し込みはここが SoT (サーバの保存と画面のフォーム・demo が同じ関数を使う)。
import type { ISODateTime, UserId } from "./common";

export const SLACK_BOT_NAME_MAX = 80;
export const SLACK_BOT_MESSAGE_MAX = 3000;
/** 本文に書くと、ボットが属するイベントの名前に置き換わる。 */
export const EVENT_TITLE_PLACEHOLDER = "{イベント名}";

/** イベントの中のパス (api-gateway の /api/v1 を除いた形)。サーバのルートと画面が同じ関数を使う。 */
export function slackBotsPath(eventId: string, botId?: string): string {
  const base = `/chat/events/${encodeURIComponent(eventId)}/slack-bots`;
  return botId === undefined ? base : `${base}/${encodeURIComponent(botId)}`;
}

/** Slack のチャンネル ID (公開 C… / 非公開 G…)。 */
const CHANNEL_ID_RE = /^[CG][A-Z0-9]{2,}$/;

/** 保存する設定 (イベントはパスで決まるので含めない)。 */
export interface SlackBotSettings {
  /** 画面の表示名。Slack の投稿者名にも使う (chat:write.customize がある時)。 */
  name: string;
  /** 投稿先の Slack チャンネル ID。 */
  channelId: string;
  /** 投稿先の表示用の名前 (# なし)。選んだ時点の名前を持つ。 */
  channelName: string;
  /** 定型メッセージ ({イベント名} を差し込める)。 */
  message: string;
}

export interface SlackBotSendError {
  /** Slack の error コード (not_in_channel など)。 */
  code: string;
  message: string;
}

export interface SlackBot extends SlackBotSettings {
  id: string;
  /** 属するイベント (作成したときのパスの eventId・変えられない)。 */
  eventId: string;
  version: number;
  lastSentAt: ISODateTime | null;
  /** 直近の送信の失敗。成功したら null に戻る。 */
  lastSendError: SlackBotSendError | null;
  createdBy: UserId;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** GET /chat/events/:eventId/slack-bots (そのイベントのボットだけ)。configured=false = chat-service に SLACK_BOT_TOKEN が無い (送れない)。 */
export interface ListSlackBotsResponse {
  items: SlackBot[];
  configured: boolean;
}

/** POST /chat/events/:eventId/slack-bots。 */
export type CreateSlackBotRequest = SlackBotSettings;

/** PUT /chat/events/:eventId/slack-bots/:id (楽観ロック)。 */
export interface UpdateSlackBotRequest extends SlackBotSettings {
  expectedVersion: number;
}

/** POST /chat/events/:eventId/slack-bots/:id/send。Slack 側の失敗も 200 で返し、bot.lastSendError に残す。 */
export type SendSlackBotResponse =
  | { ok: true; bot: SlackBot; slackTs: string }
  | { ok: false; bot: SlackBot; error: SlackBotSendError };

/** GET /chat/slack-bots/channels の 1 件 (ボットから見えるチャンネル)。 */
export interface SlackBotChannel {
  id: string;
  name: string;
  isPrivate: boolean;
  /** ボットが参加済みか。公開チャンネルは送信時に自動で参加する。 */
  isMember: boolean;
}

export interface ListSlackBotChannelsResponse {
  items: SlackBotChannel[];
}

export interface SlackBotFieldError {
  field: keyof SlackBotSettings;
  reason: "required" | "too_long" | "invalid";
}

export type ParseSlackBotResult = { ok: true; value: SlackBotSettings } | { ok: false; errors: SlackBotFieldError[] };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** 作成・編集の入力を検査して正規化する (前後の空白を落とす・# を外す)。eventId はパスで決まるので見ない。 */
export function parseSlackBotInput(body: unknown): ParseSlackBotResult {
  const b = (body ?? {}) as Record<string, unknown>;
  const errors: SlackBotFieldError[] = [];
  const name = str(b.name);
  if (!name) errors.push({ field: "name", reason: "required" });
  else if (name.length > SLACK_BOT_NAME_MAX) errors.push({ field: "name", reason: "too_long" });

  const channelId = str(b.channelId);
  if (!channelId) errors.push({ field: "channelId", reason: "required" });
  else if (!CHANNEL_ID_RE.test(channelId)) errors.push({ field: "channelId", reason: "invalid" });
  const channelName = str(b.channelName).replace(/^#/, "") || channelId;

  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (!message) errors.push({ field: "message", reason: "required" });
  else if (message.length > SLACK_BOT_MESSAGE_MAX) errors.push({ field: "message", reason: "too_long" });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name, channelId, channelName, message } };
}

/** 送る本文。{イベント名} をボットのイベントの名前に置き換える (名前が読めなければそのまま)。 */
export function renderSlackBotMessage(template: string, ctx: { eventTitle: string | null }): string {
  if (ctx.eventTitle === null) return template;
  return template.split(EVENT_TITLE_PLACEHOLDER).join(ctx.eventTitle);
}

const SEND_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  not_in_channel: "ボットがこのチャンネルに参加していません。Slack でボットをチャンネルに招待してください。",
  channel_not_found: "Slack チャンネルが見つかりません。非公開チャンネルはボットを招待すると選べます。",
  is_archived: "アーカイブ済みのチャンネルには送れません。",
  invalid_auth: "Slack のトークンが無効です。管理者に SLACK_BOT_TOKEN の確認を依頼してください。",
  not_authed: "Slack のトークンが設定されていません。管理者に SLACK_BOT_TOKEN の設定を依頼してください。",
  missing_scope: "Slack アプリの権限 (chat:write) が足りません。管理者に追加を依頼してください。",
  rate_limited: "Slack の送信回数の上限に達しました。少し待ってから送り直してください。",
  msg_too_long: "メッセージが長すぎます。",
};

/** Slack の error コードを画面に出す文にする。 */
export function slackBotErrorMessage(code: string): string {
  return SEND_ERROR_MESSAGES[code] ?? `Slack に送れませんでした (${code})`;
}
