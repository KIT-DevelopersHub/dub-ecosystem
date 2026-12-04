/// <reference lib="dom" />
// ChatApiClient — the HTTP surface FE6 depends on. All calls go through
// api-gateway `/api/v1/chat/*` (design §2-4). In the real SPA this is backed by
// FE2's `chat: ResourceClient` (theme5 1-2-7); here we ship a fetch-based impl and
// an in-memory mock (mock-client.ts) so the unit is complete without chat-service.
import type { common, identity } from "@dub/types";
import { isErrorResponse, type ErrorResponse } from "@dub/errors";
import { normalizeMessage, reactionsFromWire } from "../store/timeline";
import type {
  Bookmark,
  Channel,
  ChannelMember,
  ForwardMessageRequest,
  MarkUnreadResponse,
  Reminder,
  ThreadFollow,
  ChatSection,
  ChatSectionList,
  CreateChannelRequest,
  CustomEmoji,
  DeleteMessageResult,
  DeletionPolicyResponse,
  EditMessageRequest,
  EmojiImportResult,
  GetChannelResponse,
  ListMessagesRequest,
  ListMessagesResponse,
  Message,
  PostMessageRequest,
  PostMessageResponse,
  ReactionToggleRequest,
  ReactionToggleResponse,
  Reaction,
  ReadStateUpdateRequest,
  SearchHit,
  SearchMessagesRequest,
  SlackChannelOption,
  SlackImportJob,
  TeamSummary,
  UnfurlPreview,
  UnfurlResponse,
  UnreadSummary,
  UpdateChannelRequest,
  UpdateSectionRequest,
  WsTicketResponse,
} from "./contract";

export interface ChatApiClient {
  listChannels(eventId?: common.EventId): Promise<Channel[]>;
  createChannel(req: CreateChannelRequest): Promise<Channel>;
  getChannel(id: common.ChannelId): Promise<GetChannelResponse>;
  updateChannel(id: common.ChannelId, req: UpdateChannelRequest): Promise<Channel>;
  /** Hard delete (chat:delete_channel). Messages are erased; DMs are rejected. */
  deleteChannel(id: common.ChannelId): Promise<void>;
  /** Caller's personal sidebar sections + channel assignments. */
  listSections(): Promise<ChatSectionList>;
  createSection(name: string): Promise<ChatSection>;
  updateSection(id: string, req: UpdateSectionRequest): Promise<ChatSection>;
  deleteSection(id: string): Promise<void>;
  /** sectionId null = back to the default group. */
  setChannelSection(channelId: common.ChannelId, sectionId: string | null): Promise<void>;
  addMember(id: common.ChannelId, userId: common.UserId, role?: ChannelMember["role"]): Promise<ChannelMember>;
  removeMember(id: common.ChannelId, userId: common.UserId): Promise<void>;
  listMembers(id: common.ChannelId): Promise<ChannelMember[]>;
  searchMessages(req: SearchMessagesRequest): Promise<SearchHit[]>;
  listPinned(id: common.ChannelId): Promise<Message[]>;
  togglePin(id: common.ChannelId, messageId: common.MessageId): Promise<Message[]>;
  listMessages(req: ListMessagesRequest): Promise<ListMessagesResponse>;
  postMessage(req: PostMessageRequest): Promise<PostMessageResponse>;
  editMessage(id: common.MessageId, req: EditMessageRequest): Promise<Message>;
  deleteMessage(id: common.MessageId): Promise<DeleteMessageResult>;
  toggleReaction(id: common.MessageId, req: ReactionToggleRequest): Promise<ReactionToggleResponse>;
  /** Workspace message-deletion policy (RBAC-configurable delete behaviour). */
  getDeletionPolicy(): Promise<DeletionPolicyResponse>;
  updateReadState(req: ReadStateUpdateRequest): Promise<void>;
  listUnread(): Promise<UnreadSummary[]>; // subject from auth header — no ?userId= (chat review #10/#13)
  getWsTicket(id: common.ChannelId): Promise<WsTicketResponse>;
  resolveUsers(ids: common.UserId[]): Promise<identity.UserSummary[]>; // batch ≤50 (theme2 B1)
  /** Active members matching `q` (name / email) for the new-DM picker. Empty q = first page. */
  searchUsers(q: string): Promise<identity.UserSummary[]>;
  /**
   * チーム単位メンションに必要なチーム情報 (member-service が単一の真実源):
   * 候補 + チップの表示名に使う `teams` と、自分宛メンション判定に使う `myTeamIds`。
   */
  listMentionTeams(): Promise<MentionTeams>;
  /** Link preview (OGP) for one URL; null = no card. Best-effort: never rejects. */
  unfurl(url: string): Promise<UnfurlPreview | null>;
  // ---- Slack channel import (編集 + chat:slack_import) ----
  /** Channels the Slack bot can see (private ones only once LMB is invited). */
  listSlackChannels(): Promise<SlackChannelOption[]>;
  listSlackImportJobs(limit?: number): Promise<SlackImportJob[]>;
  /** Create, resume (failed) or restart (done) the job for a channel name / id. */
  startSlackImport(channel: string): Promise<SlackImportJob>;
  getSlackImportJob(id: string): Promise<SlackImportJob>;
  /** Advance one bounded step; safe to call repeatedly (server holds a lease). */
  stepSlackImport(id: string): Promise<SlackImportJob>;
  // ---- custom emoji (list + image: 閲覧 / Slack import: 編集 + chat:emoji_import) ----
  listCustomEmojis(): Promise<CustomEmoji[]>;
  /** Image bytes of `name` (an alias resolves server-side). Rejects on 404 / network. */
  customEmojiImage(name: string): Promise<Blob>;
  /** One bounded import batch after `after` (null = from the top). */
  importSlackEmojis(after: string | null): Promise<EmojiImportResult>;
  // ---- message actions (Slack-parity hover menu) ----
  /** Move the caller's read cursor to just before `messageId` (that message and later = unread). */
  markUnread(channelId: common.ChannelId, messageId: common.MessageId): Promise<MarkUnreadResponse>;
  listBookmarks(): Promise<Bookmark[]>;
  addBookmark(messageId: common.MessageId): Promise<void>;
  removeBookmark(messageId: common.MessageId): Promise<void>;
  listReminders(): Promise<Reminder[]>;
  /** One per message: setting again replaces the time. */
  createReminder(messageId: common.MessageId, remindAt: common.ISODateTime): Promise<Reminder>;
  deleteReminder(id: string): Promise<void>;
  listThreadFollows(): Promise<ThreadFollow[]>;
  followThread(rootId: common.MessageId): Promise<void>;
  unfollowThread(rootId: common.MessageId): Promise<void>;
  /** Post a copy of `messageId` (quoted) into another channel; returns the new message. */
  forwardMessage(messageId: common.MessageId, req: ForwardMessageRequest): Promise<Message>;
}

/** GET /api/v1/members/me/mention-teams のレスポンス。 */
export interface MentionTeams {
  teams: TeamSummary[];
  myTeamIds: string[];
}

/** Error carrying the @dub/errors wire body so callers can map codes to UI. */
export class ChatApiError extends Error {
  readonly status: number;
  readonly body: ErrorResponse | null;
  constructor(status: number, body: ErrorResponse | null) {
    super(body?.error.message ?? `HTTP ${status}`);
    this.name = "ChatApiError";
    this.status = status;
    this.body = body;
  }
  get code(): string {
    return this.body?.error.code ?? "INTERNAL";
  }
}

export interface HttpChatClientOptions {
  baseUrl?: string; // gateway origin; defaults to same-origin
  fetchImpl?: typeof fetch;
}

const API = "/api/v1";
const CHAT = `${API}/chat`;
const IDENTITY = `${API}/identity`;
// 運営チームは member-service が単一の真実源。チームメンションはそこを読むだけで、
// chat 側にチームを複製しない。
const MEMBERS = `${API}/members`;
export const IDENTITY_BATCH_MAX = 50;
const USER_SEARCH_LIMIT = 20;

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/**
 * Normalize a list response to a plain array. chat-service (and identity /users)
 * return the frozen `common.Paginated<T>` envelope `{ items, nextCursor }` for
 * channels / unread / user-resolution, whereas the mock server and a few other
 * endpoints (members, pins, search) return a bare array. Downstream code does
 * `for..of` / spread / `.find` on these results, so a non-iterable envelope object
 * crashes the whole app with "e is not iterable" (chat error-fix). Accept either
 * shape — and null/undefined — and always hand back an array.
 */
function unwrapItems<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === "object" && Array.isArray((res as { items?: unknown }).items)) {
    return (res as { items: T[] }).items;
  }
  return [];
}

/** fetch-based client. Cookie session (Web) travels via credentials: "include". */
export class HttpChatClient implements ChatApiClient {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HttpChatClientOptions = {}) {
    this.base = opts.baseUrl ?? "";
    // Bind to the global (window/globalThis) — a bare `fetch` reference called as
    // `this.fetchImpl(...)` runs with `this === client`, which native fetch rejects
    // with "Illegal invocation", so live-mode requests never leave the client.
    this.fetchImpl = opts.fetchImpl ?? fetch.bind(globalThis);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      credentials: "include",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      let parsed: ErrorResponse | null = null;
      try {
        const json: unknown = await res.json();
        if (isErrorResponse(json)) parsed = json;
      } catch {
        // non-JSON error body — leave null
      }
      throw new ChatApiError(res.status, parsed);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async listChannels(eventId?: common.EventId): Promise<Channel[]> {
    // Server returns common.Paginated<Channel> ({ items, nextCursor }); unwrap to array.
    const res = await this.request<unknown>("GET", `${CHAT}/channels${qs({ eventId })}`);
    return unwrapItems<Channel>(res);
  }
  createChannel(req: CreateChannelRequest): Promise<Channel> {
    return this.request<Channel>("POST", `${CHAT}/channels`, req);
  }
  getChannel(id: common.ChannelId): Promise<GetChannelResponse> {
    return this.request<GetChannelResponse>("GET", `${CHAT}/channels/${id}`);
  }
  updateChannel(id: common.ChannelId, req: UpdateChannelRequest): Promise<Channel> {
    return this.request<Channel>("PATCH", `${CHAT}/channels/${id}`, req);
  }
  deleteChannel(id: common.ChannelId): Promise<void> {
    return this.request<void>("DELETE", `${CHAT}/channels/${id}`);
  }
  async listSections(): Promise<ChatSectionList> {
    const res = await this.request<Partial<ChatSectionList> | null>("GET", `${CHAT}/sections`);
    return { items: res?.items ?? [], assignments: res?.assignments ?? {} };
  }
  createSection(name: string): Promise<ChatSection> {
    return this.request<ChatSection>("POST", `${CHAT}/sections`, { name });
  }
  updateSection(id: string, req: UpdateSectionRequest): Promise<ChatSection> {
    return this.request<ChatSection>("PATCH", `${CHAT}/sections/${id}`, req);
  }
  deleteSection(id: string): Promise<void> {
    return this.request<void>("DELETE", `${CHAT}/sections/${id}`);
  }
  setChannelSection(channelId: common.ChannelId, sectionId: string | null): Promise<void> {
    return this.request<void>("PUT", `${CHAT}/channels/${channelId}/section`, { sectionId });
  }
  addMember(id: common.ChannelId, userId: common.UserId, role: ChannelMember["role"] = "member"): Promise<ChannelMember> {
    return this.request<ChannelMember>("POST", `${CHAT}/channels/${id}/members`, { userId, role });
  }
  removeMember(id: common.ChannelId, userId: common.UserId): Promise<void> {
    return this.request<void>("DELETE", `${CHAT}/channels/${id}/members/${userId}`);
  }
  listMembers(id: common.ChannelId): Promise<ChannelMember[]> {
    return this.request<ChannelMember[]>("GET", `${CHAT}/channels/${id}/members`);
  }
  searchMessages(req: SearchMessagesRequest): Promise<SearchHit[]> {
    return this.request<SearchHit[]>("GET", `${CHAT}/search${qs({ q: req.q, channelId: req.channelId, limit: req.limit })}`);
  }
  listPinned(id: common.ChannelId): Promise<Message[]> {
    return this.request<Message[]>("GET", `${CHAT}/channels/${id}/pins`).then((ms) => ms.map(normalizeMessage));
  }
  togglePin(id: common.ChannelId, messageId: common.MessageId): Promise<Message[]> {
    return this.request<Message[]>("POST", `${CHAT}/channels/${id}/pins`, { messageId });
  }
  listMessages(req: ListMessagesRequest): Promise<ListMessagesResponse> {
    const { channelId, cursor, limit, threadRootId, afterMessageId } = req;
    return this.request<ListMessagesResponse>(
      "GET",
      `${CHAT}/messages${qs({ channelId, cursor, limit, threadRootId, afterMessageId })}`,
    ).then((res) => (res && Array.isArray(res.items) ? { ...res, items: res.items.map(normalizeMessage) } : res));
  }
  postMessage(req: PostMessageRequest): Promise<PostMessageResponse> {
    // Server returns the created Message (bare); the optimistic layer wants
    // { message, clientTempId }. We already hold the clientTempId we sent, so compose
    // the envelope here (mirror the shell adapter) — otherwise the optimistic entry
    // is never acked and shows "送信に失敗しました" despite a 201.
    return this.request<Message>("POST", `${CHAT}/messages`, req).then((message) => ({
      message: normalizeMessage(message),
      clientTempId: req.clientTempId,
    }));
  }
  editMessage(id: common.MessageId, req: EditMessageRequest): Promise<Message> {
    return this.request<Message>("PATCH", `${CHAT}/messages/${id}`, req).then(normalizeMessage);
  }
  deleteMessage(id: common.MessageId): Promise<DeleteMessageResult> {
    // Server envelope: { mode, message }. Normalize the tombstone (if any); `hard`
    // returns message: null and the caller drops the row from the timeline.
    return this.request<DeleteMessageResult>("DELETE", `${CHAT}/messages/${id}`).then((r) => ({
      mode: r.mode,
      message: r.message ? normalizeMessage(r.message) : null,
    }));
  }
  getDeletionPolicy(): Promise<DeletionPolicyResponse> {
    return this.request<DeletionPolicyResponse>("GET", `${CHAT}/settings/deletion-policy`);
  }
  toggleReaction(id: common.MessageId, req: ReactionToggleRequest): Promise<ReactionToggleResponse> {
    // Server returns { messageId, reactions } with reactions as a Record<emoji,userIds>;
    // normalize to the client's Reaction[] so the reconcile can apply it directly.
    return this.request<{ messageId: common.MessageId; reactions: Reaction[] | Record<string, common.UserId[]> }>(
      "POST",
      `${CHAT}/messages/${id}/reactions`,
      req,
    ).then((r) => ({ messageId: r.messageId, reactions: reactionsFromWire(r.reactions) }));
  }
  updateReadState(req: ReadStateUpdateRequest): Promise<void> {
    return this.request<void>("POST", `${CHAT}/channels/${req.channelId}/read`, req);
  }
  async listUnread(): Promise<UnreadSummary[]> {
    // Server returns { items: UnreadSummary[] } (UnreadResponse); unwrap to array.
    const res = await this.request<unknown>("GET", `${CHAT}/unread`);
    return unwrapItems<UnreadSummary>(res);
  }
  getWsTicket(id: common.ChannelId): Promise<WsTicketResponse> {
    return this.request<WsTicketResponse>("GET", `${CHAT}/channels/${id}/ws-ticket`);
  }
  async resolveUsers(ids: common.UserId[]): Promise<identity.UserSummary[]> {
    if (ids.length === 0) return [];
    const batch = ids.slice(0, IDENTITY_BATCH_MAX);
    // identity /users returns common.Paginated<UserSummary> ({ items, nextCursor }); unwrap to array.
    const res = await this.request<unknown>("GET", `${IDENTITY}/users${qs({ ids: batch.join(",") })}`);
    return unwrapItems<identity.UserSummary>(res);
  }
  async searchUsers(q: string): Promise<identity.UserSummary[]> {
    const res = await this.request<unknown>(
      "GET",
      `${IDENTITY}/users${qs({ status: "active", q: q.trim() || undefined, limit: USER_SEARCH_LIMIT })}`,
    );
    return unwrapItems<identity.UserSummary>(res);
  }
  async listMentionTeams(): Promise<MentionTeams> {
    // Self-scoped endpoint: readable by any signed-in user, unlike the roster-gated
    // /members/teams — a plain chat member must still be able to pick @統括チーム and
    // read the chip by name. The caller is taken from the session (no userId in the path).
    const res = await this.request<Partial<MentionTeams>>("GET", `${MEMBERS}/me/mention-teams`);
    return { teams: res?.teams ?? [], myTeamIds: res?.myTeamIds ?? [] };
  }

  async listSlackChannels(): Promise<SlackChannelOption[]> {
    return unwrapItems<SlackChannelOption>(await this.request<unknown>("GET", `${CHAT}/slack-import/channels`));
  }
  async listSlackImportJobs(limit?: number): Promise<SlackImportJob[]> {
    return unwrapItems<SlackImportJob>(await this.request<unknown>("GET", `${CHAT}/slack-import/jobs${qs({ limit })}`));
  }
  startSlackImport(channel: string): Promise<SlackImportJob> {
    return this.request<SlackImportJob>("POST", `${CHAT}/slack-import/jobs`, { channel });
  }
  getSlackImportJob(id: string): Promise<SlackImportJob> {
    return this.request<SlackImportJob>("GET", `${CHAT}/slack-import/jobs/${encodeURIComponent(id)}`);
  }
  stepSlackImport(id: string): Promise<SlackImportJob> {
    return this.request<SlackImportJob>("POST", `${CHAT}/slack-import/jobs/${encodeURIComponent(id)}/step`);
  }

  async listCustomEmojis(): Promise<CustomEmoji[]> {
    return unwrapItems<CustomEmoji>(await this.request<unknown>("GET", `${CHAT}/custom-emojis`));
  }
  async customEmojiImage(name: string): Promise<Blob> {
    const res = await this.fetchImpl(`${this.base}${CHAT}/custom-emojis/${encodeURIComponent(name)}/image`, { credentials: "include" });
    if (!res.ok) throw new ChatApiError(res.status, null);
    return res.blob();
  }
  importSlackEmojis(after: string | null): Promise<EmojiImportResult> {
    return this.request<EmojiImportResult>("POST", `${CHAT}/custom-emojis/slack-import`, { after });
  }

  async unfurl(url: string): Promise<UnfurlPreview | null> {
    try {
      const res = await this.request<UnfurlResponse>("GET", `${CHAT}/unfurl${qs({ url })}`);
      return res?.preview ?? null;
    } catch {
      return null; // 400 (blocked url) / network — the card is optional
    }
  }

  markUnread(channelId: common.ChannelId, messageId: common.MessageId): Promise<MarkUnreadResponse> {
    return this.request<MarkUnreadResponse>("POST", `${CHAT}/channels/${channelId}/unread`, { messageId });
  }
  async listBookmarks(): Promise<Bookmark[]> {
    const items = unwrapItems<Bookmark>(await this.request<unknown>("GET", `${CHAT}/bookmarks`));
    return items.map((b) => ({ ...b, message: normalizeMessage(b.message) }));
  }
  addBookmark(messageId: common.MessageId): Promise<void> {
    return this.request<void>("PUT", `${CHAT}/messages/${messageId}/bookmark`);
  }
  removeBookmark(messageId: common.MessageId): Promise<void> {
    return this.request<void>("DELETE", `${CHAT}/messages/${messageId}/bookmark`);
  }
  async listReminders(): Promise<Reminder[]> {
    const items = unwrapItems<Reminder>(await this.request<unknown>("GET", `${CHAT}/reminders`));
    return items.map((r) => ({ ...r, message: normalizeMessage(r.message) }));
  }
  createReminder(messageId: common.MessageId, remindAt: common.ISODateTime): Promise<Reminder> {
    return this.request<Reminder>("POST", `${CHAT}/reminders`, { messageId, remindAt }).then((r) => ({
      ...r,
      message: normalizeMessage(r.message),
    }));
  }
  deleteReminder(id: string): Promise<void> {
    return this.request<void>("DELETE", `${CHAT}/reminders/${encodeURIComponent(id)}`);
  }
  async listThreadFollows(): Promise<ThreadFollow[]> {
    return unwrapItems<ThreadFollow>(await this.request<unknown>("GET", `${CHAT}/thread-follows`));
  }
  followThread(rootId: common.MessageId): Promise<void> {
    return this.request<void>("PUT", `${CHAT}/messages/${rootId}/follow`);
  }
  unfollowThread(rootId: common.MessageId): Promise<void> {
    return this.request<void>("DELETE", `${CHAT}/messages/${rootId}/follow`);
  }
  forwardMessage(messageId: common.MessageId, req: ForwardMessageRequest): Promise<Message> {
    return this.request<Message>("POST", `${CHAT}/messages/${messageId}/forward`, req).then(normalizeMessage);
  }
}
