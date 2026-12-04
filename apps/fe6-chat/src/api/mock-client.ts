// In-memory ChatApiClient — the Phase0 mock server (design §7). Backs standalone
// dev and unit tests without chat-service. Deterministic, dependency-free.
import { chat, type common, type identity } from "@dub/types";
import { newChannelId, newMessageId } from "../lib/ulid";
import { mentionsMe } from "../lib/mentions";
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
  EmojiImportResult,
  DeleteMessageResult,
  DeletionPolicyResponse,
  EditMessageRequest,
  GetChannelResponse,
  ListMessagesRequest,
  ListMessagesResponse,
  Message,
  MessageDeletionPolicy,
  PostMessageRequest,
  PostMessageResponse,
  ReactionToggleRequest,
  ReactionToggleResponse,
  ReadStateUpdateRequest,
  SearchHit,
  SearchMessagesRequest,
  SlackChannelOption,
  SlackImportJob,
  TeamSummary,
  UnfurlPreview,
  UnreadSummary,
  UpdateChannelRequest,
  UpdateSectionRequest,
  WsTicketResponse,
} from "./contract";
import type { ChatApiClient, MentionTeams } from "./client";
import { ChatApiError } from "./client";
import { toggleReactionLocal } from "../store/timeline";
import { mockUnfurl } from "../lib/unfurl-mock";
import { createSlackImportSim, type ImportedChannel, type SimResult, type SlackDemoAuthors, type SlackImportSim } from "../lib/slack-import-demo";
import { createCustomEmojiSim, type CustomEmojiSim } from "../lib/custom-emoji-demo";

const now = (): common.ISODateTime => new Date().toISOString();

export interface MockSeed {
  currentUserId: common.UserId;
  channels?: Channel[];
  messages?: Message[];
  members?: ChannelMember[];
  users?: identity.UserSummary[];
  pins?: { channelId: common.ChannelId; messageId: common.MessageId }[];
  /** 運営チーム (チーム単位メンションの候補). */
  teams?: TeamSummary[];
  /** currentUserId が所属するチーム — チーム経由の自分宛メンション判定用. */
  myTeamIds?: string[];
  /** currentUserId の個人サイドバーセクション. */
  sections?: ChatSection[];
  /** channelId -> sectionId. */
  sectionAssignments?: Record<common.ChannelId, string>;
  /** Seed users the simulated Slack import attributes posts to (default: the caller). */
  slackAuthors?: SlackDemoAuthors;
}

const notFound = (what: string) =>
  new ChatApiError(404, { error: { code: "NOT_FOUND", message: `${what} not found`, retryable: false } });
const invalid = (message: string) =>
  new ChatApiError(400, { error: { code: "VALIDATION_FAILED", message, retryable: false } });
const SECTION_NAME_MAX = 40;

export class MockChatClient implements ChatApiClient {
  private channels = new Map<common.ChannelId, Channel>();
  private messages: Message[] = [];
  private members: ChannelMember[] = [];
  private users = new Map<common.UserId, identity.UserSummary>();
  private teams: TeamSummary[] = [];
  private myTeamIds: string[] = [];
  private readState = new Map<common.ChannelId, common.MessageId | null>();
  private bookmarks = new Map<common.MessageId, common.ISODateTime>();
  private reminders = new Map<string, { id: string; messageId: common.MessageId; remindAt: common.ISODateTime; createdAt: common.ISODateTime }>();
  private reminderSeq = 0;
  private follows = new Map<common.MessageId, common.ISODateTime>();
  private pins = new Map<common.ChannelId, Set<common.MessageId>>();
  private sections: ChatSection[] = [];
  private sectionAssignments = new Map<common.ChannelId, string>();
  private sectionSeq = 0;
  private readonly me: common.UserId;
  private readonly slackAuthors: SlackDemoAuthors;
  private slackSim: SlackImportSim | null = null;
  private emojiSim: CustomEmojiSim | null = null;
  /** Workspace message-deletion policy (mock default = product default: all hard). */
  private deletionPolicy: MessageDeletionPolicy = { ...chat.DEFAULT_MESSAGE_DELETION_POLICY };
  private deletionPolicyVersion = 0;
  /** Latency injected per call (ms). 0 = synchronous microtask. */
  latencyMs = 0;
  /** When set, the next mutating call rejects with this error, then resets. */
  nextError: ChatApiError | null = null;

  constructor(seed: MockSeed) {
    this.me = seed.currentUserId;
    this.slackAuthors = seed.slackAuthors ?? { me: this.me, a: this.me, b: this.me, disabled: this.me };
    for (const c of seed.channels ?? []) this.channels.set(c.id, c);
    this.messages = (seed.messages ?? []).slice().sort((a, b) => (a.id < b.id ? -1 : 1));
    this.members = seed.members ?? [];
    for (const u of seed.users ?? []) this.users.set(u.id, u);
    this.teams = seed.teams ?? [];
    this.myTeamIds = seed.myTeamIds ?? [];
    this.sections = (seed.sections ?? []).map((x) => ({ ...x }));
    for (const [c, sec] of Object.entries(seed.sectionAssignments ?? {})) this.sectionAssignments.set(c, sec);
    for (const p of seed.pins ?? []) {
      const set = this.pins.get(p.channelId) ?? new Set<common.MessageId>();
      set.add(p.messageId);
      this.pins.set(p.channelId, set);
    }
  }

  private async settle<T>(value: T): Promise<T> {
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      throw err;
    }
    if (this.latencyMs > 0) await new Promise((r) => globalThis.setTimeout(r, this.latencyMs));
    return value;
  }

  async listChannels(eventId?: common.EventId): Promise<Channel[]> {
    const all = [...this.channels.values()];
    return this.settle(eventId ? all.filter((c) => c.eventId === eventId) : all);
  }

  async createChannel(req: CreateChannelRequest): Promise<Channel> {
    const isDm = req.type === "dm";
    const memberIds = [...new Set([this.me, ...(req.memberIds ?? [])])];
    if (isDm) {
      // Mirrors chat-service: same participant set -> the existing DM (idempotent).
      const key = [...memberIds].sort().join(",");
      const existing = [...this.channels.values()].find(
        (c) => c.type === "dm" && [...(c.memberIds ?? [])].sort().join(",") === key,
      );
      if (existing) return this.settle(existing);
    }
    const id = newChannelId();
    const channel: Channel = {
      id,
      orgId: "org_devhub",
      type: req.type,
      visibility: isDm ? "private" : (req.visibility ?? "public"),
      name: req.name,
      topic: req.topic ?? null,
      eventId: req.eventId ?? null,
      archived: false,
      memberCount: memberIds.length,
      version: 1,
      createdAt: now(),
      updatedAt: now(),
      ...(isDm ? { memberIds } : {}),
    };
    this.channels.set(id, channel);
    for (const userId of memberIds) {
      this.members.push({ channelId: id, userId, role: userId === this.me && !isDm ? "admin" : "member", joinedAt: now() });
    }
    return this.settle(channel);
  }

  async getChannel(id: common.ChannelId): Promise<GetChannelResponse> {
    const channel = this.channels.get(id);
    if (!channel) throw new ChatApiError(404, { error: { code: "NOT_FOUND", message: "channel not found", retryable: false } });
    const membership = this.members.find((m) => m.channelId === id && m.userId === this.me) ?? null;
    return this.settle({ channel, membership });
  }

  async updateChannel(id: common.ChannelId, req: UpdateChannelRequest): Promise<Channel> {
    const channel = this.channels.get(id);
    if (!channel) throw new ChatApiError(404, { error: { code: "NOT_FOUND", message: "channel not found", retryable: false } });
    if (channel.version !== req.version) {
      throw new ChatApiError(409, { error: { code: "CHAT_VERSION_CONFLICT", message: "version conflict", retryable: false } });
    }
    const next: Channel = {
      ...channel,
      name: req.name ?? channel.name,
      topic: req.topic === undefined ? channel.topic : req.topic,
      archived: req.archived ?? channel.archived,
      version: channel.version + 1,
      updatedAt: now(),
    };
    this.channels.set(id, next);
    return this.settle(next);
  }

  async deleteChannel(id: common.ChannelId): Promise<void> {
    const channel = this.channels.get(id);
    if (!channel) throw notFound("channel");
    if (channel.type === "dm") throw invalid("direct messages cannot be deleted");
    await this.settle(undefined);
    // Mirrors chat-service: everything hanging off the channel goes with it.
    this.channels.delete(id);
    this.messages = this.messages.filter((m) => m.channelId !== id);
    this.members = this.members.filter((m) => m.channelId !== id);
    this.pins.delete(id);
    this.readState.delete(id);
    this.sectionAssignments.delete(id);
  }

  async listSections(): Promise<ChatSectionList> {
    const items = this.sections.slice().sort((a, b) => a.position - b.position).map((x) => ({ ...x }));
    return this.settle({ items, assignments: Object.fromEntries(this.sectionAssignments) });
  }

  async createSection(name: string): Promise<ChatSection> {
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > SECTION_NAME_MAX) throw invalid("section name must be 1..40 chars");
    await this.settle(undefined);
    const position = this.sections.reduce((max, x) => Math.max(max, x.position + 1), 0);
    const section: ChatSection = { id: `sec_mock${++this.sectionSeq}`, name: trimmed, position, createdAt: now() };
    this.sections.push(section);
    return { ...section };
  }

  async updateSection(id: string, req: UpdateSectionRequest): Promise<ChatSection> {
    const idx = this.sections.findIndex((x) => x.id === id);
    if (idx < 0) throw notFound("section");
    const name = req.name === undefined ? undefined : req.name.trim();
    if (name !== undefined && (name.length === 0 || name.length > SECTION_NAME_MAX)) {
      throw invalid("section name must be 1..40 chars");
    }
    await this.settle(undefined);
    const next: ChatSection = { ...this.sections[idx]!, ...(name !== undefined ? { name } : {}), ...(req.position !== undefined ? { position: req.position } : {}) };
    this.sections[idx] = next;
    return { ...next };
  }

  async deleteSection(id: string): Promise<void> {
    if (!this.sections.some((x) => x.id === id)) throw notFound("section");
    await this.settle(undefined);
    this.sections = this.sections.filter((x) => x.id !== id);
    for (const [c, sec] of [...this.sectionAssignments]) if (sec === id) this.sectionAssignments.delete(c);
  }

  async setChannelSection(channelId: common.ChannelId, sectionId: string | null): Promise<void> {
    if (!this.channels.has(channelId)) throw notFound("channel");
    if (sectionId !== null && !this.sections.some((x) => x.id === sectionId)) throw notFound("section");
    await this.settle(undefined);
    if (sectionId === null) this.sectionAssignments.delete(channelId);
    else this.sectionAssignments.set(channelId, sectionId);
  }

  async addMember(id: common.ChannelId, userId: common.UserId, role: ChannelMember["role"] = "member"): Promise<ChannelMember> {
    const member: ChannelMember = { channelId: id, userId, role, joinedAt: now() };
    this.members.push(member);
    const channel = this.channels.get(id);
    if (channel) this.channels.set(id, { ...channel, memberCount: channel.memberCount + 1 });
    return this.settle(member);
  }

  async removeMember(id: common.ChannelId, userId: common.UserId): Promise<void> {
    this.members = this.members.filter((m) => !(m.channelId === id && m.userId === userId));
    const channel = this.channels.get(id);
    if (channel) this.channels.set(id, { ...channel, memberCount: Math.max(0, channel.memberCount - 1) });
    return this.settle(undefined);
  }

  async listMembers(id: common.ChannelId): Promise<ChannelMember[]> {
    const recorded = this.members.filter((m) => m.channelId === id);
    const channel = this.channels.get(id);
    // Synthesize a populated roster for the demo: topic/event channels include the
    // whole workspace (caller = admin); DMs keep just the recorded members. This
    // keeps the members popover realistic without bloating the seed.
    if (channel && channel.type !== "dm") {
      const byUser = new Map(recorded.map((m) => [m.userId, m]));
      for (const u of this.users.keys()) {
        if (!byUser.has(u)) {
          byUser.set(u, { channelId: id, userId: u, role: u === this.me ? "admin" : "member", joinedAt: now() });
        }
      }
      return this.settle([...byUser.values()]);
    }
    return this.settle(recorded);
  }

  async searchMessages(req: SearchMessagesRequest): Promise<SearchHit[]> {
    const q = req.q.trim().toLowerCase();
    if (q.length === 0) return this.settle([]);
    const limit = req.limit ?? 50;
    const hits: SearchHit[] = [];
    // newest first
    for (let i = this.messages.length - 1; i >= 0 && hits.length < limit; i--) {
      const m = this.messages[i]!;
      if (m.deletedAt) continue;
      if (req.channelId && m.channelId !== req.channelId) continue;
      if (!m.body.toLowerCase().includes(q)) continue;
      const ch = this.channels.get(m.channelId);
      if (!ch) continue;
      hits.push({ message: m, channelId: ch.id, channelName: ch.name, channelType: ch.type });
    }
    return this.settle(hits);
  }

  async listPinned(id: common.ChannelId): Promise<Message[]> {
    const set = this.pins.get(id);
    if (!set) return this.settle([]);
    const out = this.messages.filter((m) => set.has(m.id) && !m.deletedAt).sort((a, b) => (a.id < b.id ? 1 : -1));
    return this.settle(out);
  }

  async togglePin(id: common.ChannelId, messageId: common.MessageId): Promise<Message[]> {
    const set = this.pins.get(id) ?? new Set<common.MessageId>();
    if (set.has(messageId)) set.delete(messageId);
    else set.add(messageId);
    this.pins.set(id, set);
    return this.listPinned(id);
  }

  async listMessages(req: ListMessagesRequest): Promise<ListMessagesResponse> {
    const inChannel = this.messages.filter(
      (m) => m.channelId === req.channelId && (req.threadRootId ? m.threadRootId === req.threadRootId : m.threadRootId === null),
    );
    const limit = req.limit ?? 50;
    if (req.afterMessageId) {
      // ULID-ascending gap-fill (design §8-2 A)
      const after = inChannel.filter((m) => m.id > req.afterMessageId!);
      const page = after.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor = after.length > page.length && last ? `after:${last.id}` : null;
      return this.settle({ items: page, nextCursor });
    }
    // descending history page; cursor = "before:<id>"
    const before = req.cursor?.startsWith("before:") ? req.cursor.slice("before:".length) : null;
    const older = before ? inChannel.filter((m) => m.id < before) : inChannel;
    const tail = older.slice(Math.max(0, older.length - limit));
    const nextCursor = older.length > tail.length && tail[0] ? `before:${tail[0].id}` : null;
    return this.settle({ items: tail, nextCursor });
  }

  async postMessage(req: PostMessageRequest): Promise<PostMessageResponse> {
    const channel = this.channels.get(req.channelId);
    if (channel?.archived) {
      throw new ChatApiError(409, { error: { code: "CHAT_ARCHIVED_CHANNEL", message: "channel archived", retryable: false } });
    }
    if (req.body.trim().length === 0 && (req.attachments?.length ?? 0) === 0) {
      throw new ChatApiError(400, { error: { code: "VALIDATION_FAILED", message: "empty body", retryable: false } });
    }
    // consume latency + any primed error BEFORE mutating in-memory state
    await this.settle(undefined);
    const message: Message = {
      id: newMessageId(),
      channelId: req.channelId,
      authorId: this.me,
      body: req.body,
      threadRootId: req.threadRootId ?? null,
      replyCount: 0,
      reactions: [],
      attachments: req.attachments ?? [],
      editedAt: null,
      deletedAt: null,
      version: 1,
      createdAt: now(),
    };
    this.messages.push(message);
    if (req.threadRootId) {
      const rootIdx = this.messages.findIndex((m) => m.id === req.threadRootId);
      if (rootIdx >= 0) {
        const root = this.messages[rootIdx]!;
        this.messages[rootIdx] = { ...root, replyCount: root.replyCount + 1 };
      }
    }
    return { message, clientTempId: req.clientTempId };
  }

  async editMessage(id: common.MessageId, req: EditMessageRequest): Promise<Message> {
    const idx = this.messages.findIndex((m) => m.id === id);
    if (idx < 0) throw new ChatApiError(404, { error: { code: "NOT_FOUND", message: "message not found", retryable: false } });
    const msg = this.messages[idx]!;
    if (msg.version !== req.version) {
      throw new ChatApiError(409, { error: { code: "CHAT_VERSION_CONFLICT", message: "version conflict", retryable: false } });
    }
    const next: Message = { ...msg, body: req.body, editedAt: now(), version: msg.version + 1 };
    this.messages[idx] = next;
    return this.settle(next);
  }

  async deleteMessage(id: common.MessageId): Promise<DeleteMessageResult> {
    const idx = this.messages.findIndex((m) => m.id === id);
    if (idx < 0) throw new ChatApiError(404, { error: { code: "NOT_FOUND", message: "message not found", retryable: false } });
    const msg = this.messages[idx]!;
    // Mirrors chat-service: a deleted message leaves no bookmark / follow / reminder behind.
    this.bookmarks.delete(id);
    this.follows.delete(id);
    for (const [rid, r] of this.reminders) if (r.messageId === id) this.reminders.delete(rid);
    // Single-user dev: treat the caller as a plain member (member tier). Default
    // policy is `hard`, so a delete erases the row (mirrors production default).
    const mode = this.deletionPolicy.member;
    if (mode === "hard") {
      this.messages.splice(idx, 1);
      // drop dependent pins for the erased message
      for (const set of this.pins.values()) set.delete(id);
      return this.settle({ mode, message: null });
    }
    const next: Message = { ...msg, deletedAt: now(), body: "", attachments: [], version: msg.version + 1 };
    this.messages[idx] = next;
    return this.settle({ mode, message: next });
  }

  async getDeletionPolicy(): Promise<DeletionPolicyResponse> {
    return this.settle({ policy: { ...this.deletionPolicy }, version: this.deletionPolicyVersion });
  }

  /** Test/dev helper: switch the mock's deletion policy (mirrors the ロール管理 toggle). */
  setDeletionPolicy(policy: MessageDeletionPolicy): void {
    this.deletionPolicy = { ...policy };
    this.deletionPolicyVersion += 1;
  }

  async toggleReaction(id: common.MessageId, req: ReactionToggleRequest): Promise<ReactionToggleResponse> {
    const idx = this.messages.findIndex((m) => m.id === id);
    if (idx < 0) throw new ChatApiError(404, { error: { code: "NOT_FOUND", message: "message not found", retryable: false } });
    this.messages = toggleReactionLocal(this.messages, id, req.emoji, this.me);
    const updated = this.messages.find((m) => m.id === id)!;
    // Match the server contract: return only the affected message's reactions.
    return this.settle({ messageId: id, reactions: updated.reactions });
  }

  async updateReadState(req: ReadStateUpdateRequest): Promise<void> {
    this.readState.set(req.channelId, req.lastReadMessageId);
    return this.settle(undefined);
  }

  async listUnread(): Promise<UnreadSummary[]> {
    const out: UnreadSummary[] = [];
    for (const channelId of this.channels.keys()) {
      const lastRead = this.readState.get(channelId) ?? null;
      const unread = this.messages.filter(
        (m) =>
          m.channelId === channelId &&
          m.threadRootId === null &&
          m.authorId !== this.me &&
          (lastRead === null || m.id > lastRead),
      );
      out.push({
        channelId,
        unreadCount: unread.length,
        lastReadMessageId: lastRead,
        mentioned: unread.some((m) => mentionsMe(m.body, this.me, this.myTeamIds)),
      });
    }
    return this.settle(out);
  }

  async getWsTicket(id: common.ChannelId): Promise<WsTicketResponse> {
    return this.settle({
      ticket: `mock-ticket-${id}`,
      doUrl: `wss://chat-rt.developershub.jp/ws/${id}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
  }

  async resolveUsers(ids: common.UserId[]): Promise<identity.UserSummary[]> {
    const out: identity.UserSummary[] = [];
    for (const id of ids.slice(0, 50)) {
      const u = this.users.get(id);
      out.push(u ?? { id, displayName: id, avatarUrl: null });
    }
    return this.settle(out);
  }

  async searchUsers(q: string): Promise<identity.UserSummary[]> {
    const needle = q.trim();
    const all = [...this.users.values()];
    return this.settle((needle ? all.filter((u) => u.displayName.includes(needle)) : all).slice(0, 20));
  }

  async listMentionTeams(): Promise<MentionTeams> {
    return this.settle({ teams: this.teams.map((t) => ({ ...t })), myTeamIds: [...this.myTeamIds] });
  }

  async unfurl(url: string): Promise<UnfurlPreview | null> {
    // Parity with HttpChatClient: best-effort, never rejects (a primed nextError -> no card).
    try {
      return await this.settle(mockUnfurl(url));
    } catch {
      return null;
    }
  }
  // ---- Slack channel import (simulated; created lazily so other tests see the plain seed) ----
  private sim(): SlackImportSim {
    this.slackSim ??= createSlackImportSim({ authors: this.slackAuthors, onDone: (c) => this.materializeImport(c) });
    return this.slackSim;
  }

  private materializeImport(c: ImportedChannel): void {
    const ts = now();
    const prev = this.channels.get(c.id);
    this.channels.set(c.id, {
      id: c.id,
      orgId: "org_devhub",
      type: "topic",
      visibility: c.visibility,
      name: c.name,
      topic: c.topic,
      eventId: null,
      archived: c.archived,
      memberCount: c.memberCount,
      version: prev?.version ?? 1,
      createdAt: prev?.createdAt ?? ts,
      updatedAt: ts,
    });
    if (!this.members.some((m) => m.channelId === c.id && m.userId === this.me)) {
      this.members.push({ channelId: c.id, userId: this.me, role: "admin", joinedAt: ts });
    }
    const ids = new Set(c.messages.map((m) => m.id));
    this.messages = [...this.messages.filter((m) => !ids.has(m.id)), ...c.messages].sort((a, b) => (a.id < b.id ? -1 : 1));
    this.pins.set(c.id, new Set(c.pinnedIds));
    for (const u of c.placeholderUsers) if (!this.users.has(u.id)) this.users.set(u.id, { ...u, avatarUrl: null });
  }

  private simValue<T>(r: SimResult<T>): Promise<T> {
    if (r.ok) return this.settle(r.value);
    return Promise.reject(new ChatApiError(r.status, { error: { code: r.code, message: r.message, retryable: false } }));
  }

  async listSlackChannels(): Promise<SlackChannelOption[]> {
    return this.settle(this.sim().listChannels());
  }
  async listSlackImportJobs(limit?: number): Promise<SlackImportJob[]> {
    return this.settle(this.sim().listJobs(limit));
  }
  startSlackImport(channel: string): Promise<SlackImportJob> {
    return this.simValue(this.sim().createJob(channel));
  }
  getSlackImportJob(id: string): Promise<SlackImportJob> {
    return this.simValue(this.sim().getJob(id));
  }
  stepSlackImport(id: string): Promise<SlackImportJob> {
    return this.simValue(this.sim().step(id));
  }

  // ---- custom emoji (simulated Slack workspace; see lib/custom-emoji-demo.ts) ----
  private emojis(): CustomEmojiSim {
    this.emojiSim ??= createCustomEmojiSim();
    return this.emojiSim;
  }
  async listCustomEmojis(): Promise<CustomEmoji[]> {
    return this.settle(this.emojis().list());
  }
  async customEmojiImage(name: string): Promise<Blob> {
    const img = this.emojis().image(name);
    if (!img) throw notFound(`custom_emoji ${name}`);
    return this.settle(new Blob([img.body], { type: img.contentType }));
  }
  async importSlackEmojis(after: string | null): Promise<EmojiImportResult> {
    return this.settle(this.emojis().importStep(after));
  }

  // ---- message actions (mirrors chat-service; caller-scoped rows) ----
  private liveMessage(id: common.MessageId): Message {
    const m = this.messages.find((x) => x.id === id);
    if (!m || m.deletedAt) throw notFound("message");
    return m;
  }
  private channelContext(channelId: common.ChannelId): { channelName: string; channelType: Channel["type"] } {
    const ch = this.channels.get(channelId);
    return { channelName: ch?.name ?? "", channelType: ch?.type ?? "topic" };
  }

  async markUnread(channelId: common.ChannelId, messageId: common.MessageId): Promise<MarkUnreadResponse> {
    const target = this.liveMessage(messageId);
    if (target.channelId !== channelId || target.threadRootId !== null) throw invalid("messageId not_in_channel");
    await this.settle(undefined);
    const before = this.messages.filter((m) => m.channelId === channelId && m.threadRootId === null && m.id < messageId);
    const lastReadMessageId = before[before.length - 1]?.id ?? null;
    this.readState.set(channelId, lastReadMessageId);
    const unread = (await this.listUnread()).find((u) => u.channelId === channelId);
    return { channelId, unreadCount: unread?.unreadCount ?? 0, lastReadMessageId };
  }

  async listBookmarks(): Promise<Bookmark[]> {
    const out: Bookmark[] = [];
    for (const [messageId, createdAt] of this.bookmarks) {
      const m = this.messages.find((x) => x.id === messageId && !x.deletedAt);
      if (m) out.push({ messageId, channelId: m.channelId, ...this.channelContext(m.channelId), createdAt, message: m });
    }
    return this.settle(out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)));
  }
  async addBookmark(messageId: common.MessageId): Promise<void> {
    this.liveMessage(messageId);
    await this.settle(undefined);
    if (!this.bookmarks.has(messageId)) this.bookmarks.set(messageId, now());
  }
  async removeBookmark(messageId: common.MessageId): Promise<void> {
    await this.settle(undefined);
    this.bookmarks.delete(messageId);
  }

  private toReminder(r: { id: string; messageId: common.MessageId; remindAt: string; createdAt: string }): Reminder | null {
    const m = this.messages.find((x) => x.id === r.messageId && !x.deletedAt);
    return m ? { ...r, channelId: m.channelId, ...this.channelContext(m.channelId), message: m } : null;
  }
  async listReminders(): Promise<Reminder[]> {
    const out = [...this.reminders.values()].map((r) => this.toReminder(r)).filter((r): r is Reminder => r !== null);
    return this.settle(out.sort((a, b) => (a.remindAt < b.remindAt ? -1 : 1)));
  }
  async createReminder(messageId: common.MessageId, remindAt: common.ISODateTime): Promise<Reminder> {
    this.liveMessage(messageId);
    if (!(Date.parse(remindAt) > Date.now())) throw invalid("remindAt invalid");
    await this.settle(undefined);
    for (const [id, r] of this.reminders) if (r.messageId === messageId) this.reminders.delete(id);
    const row = { id: `crem_mock${++this.reminderSeq}`, messageId, remindAt, createdAt: now() };
    this.reminders.set(row.id, row);
    return this.toReminder(row)!;
  }
  async deleteReminder(id: string): Promise<void> {
    if (!this.reminders.has(id)) throw notFound("reminder");
    await this.settle(undefined);
    this.reminders.delete(id);
  }

  async listThreadFollows(): Promise<ThreadFollow[]> {
    const out: ThreadFollow[] = [];
    for (const [messageId, createdAt] of this.follows) {
      const m = this.messages.find((x) => x.id === messageId);
      if (m) out.push({ messageId, channelId: m.channelId, createdAt });
    }
    return this.settle(out);
  }
  async followThread(rootId: common.MessageId): Promise<void> {
    const m = this.liveMessage(rootId);
    if (m.threadRootId !== null) throw invalid("not_thread_root");
    await this.settle(undefined);
    if (!this.follows.has(rootId)) this.follows.set(rootId, now());
  }
  async unfollowThread(rootId: common.MessageId): Promise<void> {
    await this.settle(undefined);
    this.follows.delete(rootId);
  }

  async forwardMessage(messageId: common.MessageId, req: ForwardMessageRequest): Promise<Message> {
    const source = this.liveMessage(messageId);
    const target = this.channels.get(req.channelId);
    if (!target) throw notFound("channel");
    if (target.archived) {
      throw new ChatApiError(409, { error: { code: "CHAT_ARCHIVED_CHANNEL", message: "channel archived", retryable: false } });
    }
    await this.settle(undefined);
    const forwarded =
      source.forwarded && source.body.trim() === ""
        ? source.forwarded
        : {
            messageId: source.id,
            channelId: source.channelId,
            ...this.channelContext(source.channelId),
            authorId: source.authorId,
            body: source.body,
            createdAt: source.createdAt,
          };
    const message: Message = {
      id: newMessageId(),
      channelId: req.channelId,
      authorId: this.me,
      body: (req.comment ?? "").trim(),
      threadRootId: null,
      replyCount: 0,
      reactions: [],
      attachments: [],
      editedAt: null,
      deletedAt: null,
      version: 1,
      createdAt: now(),
      forwarded,
    };
    this.messages.push(message);
    return message;
  }
}
