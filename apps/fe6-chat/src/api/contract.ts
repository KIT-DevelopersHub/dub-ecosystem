// FE6 local view of the chat-service HTTP contract consumed via api-gateway.
//
// The frozen @dub/types `chat` namespace only carries the RT wire contract
// (ChatRealtimeEvent, WsTicketResponse) plus STUB Channel/Message shells, because
// chat-service is △ (9-C activation pending). Per FE6 design §5 ("契約名のみ依存")
// FE6 implements against the *expected* contract + mock server until chat-service
// freezes the rest. These types are that expected contract; they DO NOT redefine
// anything already frozen — RT types are imported from @dub/types and re-exported.
//
// IDs / pagination / optimistic-lock come from @dub/types common (single source).
import type { common, chat } from "@dub/types";

// Re-export the frozen RT wire contract so the unit has one import surface.
// (@dub/types exposes namespaces via the package root only — no `/chat` subpath.)
export type ChatRealtimeEvent = chat.ChatRealtimeEvent;
export type WsTicketResponse = chat.WsTicketResponse;

export type ChannelType = "topic" | "event" | "dm";
export type ChannelVisibility = "public" | "private";
export type MemberRole = "admin" | "member";

export interface Reaction {
  emoji: string;
  userIds: common.UserId[];
}

/**
 * 運営チーム (member-service `member.Team`) as the composer needs it for チーム単位
 * メンション. Structurally a subset of the canonical shape, so the raw
 * GET /api/v1/members/teams rows are assignable as-is (single source of truth
 * stays member-service — FE6 never invents teams).
 */
export interface TeamSummary {
  id: string;
  key: string;
  name: string;
  color?: string | null;
}

export interface Attachment {
  fileId: common.FileId;
  name: string;
  mime: string;
  size: number;
  // Preview URL (data: URL in standalone/mock; object storage URL when served by
  // file-meta). Optional so the frozen upload hand-off (fileId only) still holds.
  url?: string | null;
}

export interface Channel extends common.Versioned {
  id: common.ChannelId;
  orgId: common.OrgId;
  type: ChannelType;
  visibility: ChannelVisibility; // "private" channels show a lock and are invite-only
  name: string;
  topic: string | null;
  eventId: common.EventId | null; // set when type === "event"
  archived: boolean;
  memberCount: number;
  createdAt: common.ISODateTime;
  updatedAt: common.ISODateTime;
  // type === "dm" only: participants. A DM is labelled by "the other side", which
  // differs per viewer, so the stored `name` is just a fallback.
  memberIds?: common.UserId[];
}

export interface ChannelMember {
  channelId: common.ChannelId;
  userId: common.UserId;
  role: MemberRole;
  joinedAt: common.ISODateTime;
}

// GetChannelResponse — chat review #14 (detail + caller's own membership).
export interface GetChannelResponse {
  channel: Channel;
  membership: ChannelMember | null;
}

export interface Message extends common.Versioned {
  id: common.MessageId; // ULID — ascending order is chronological
  channelId: common.ChannelId;
  // null = system post (chat-service `kind: "system"`, e.g. "Channel #general
  // created.", notification→chat delivery). System posts have no author — the wire
  // is `authorId: UserId | null` (services/chat-service/src/types.ts). Modeling it
  // non-null let a null slip into the Avatar (initials(null).trim()) and crash the
  // whole chat screen; renderers must treat null as "system".
  authorId: common.UserId | null;
  body: string; // Markdown subset; mentions encoded as <@userId> / <!team:teamId>
  threadRootId: common.MessageId | null; // null = top-level
  replyCount: number;
  reactions: Reaction[];
  attachments: Attachment[];
  editedAt: common.ISODateTime | null;
  deletedAt: common.ISODateTime | null; // set = tombstone (render as redacted)
  createdAt: common.ISODateTime;
  /** Set when this message forwards another one (snapshot taken at forward time). */
  forwarded?: ForwardedMessage | null;
}

/** Snapshot of the forwarded original (POST /messages/:id/forward). */
export interface ForwardedMessage {
  messageId: common.MessageId;
  channelId: common.ChannelId;
  channelName: string;
  channelType: ChannelType;
  authorId: common.UserId | null;
  body: string;
  createdAt: common.ISODateTime;
}

export interface ForwardMessageRequest {
  channelId: common.ChannelId;
  comment?: string;
}

/** GET /bookmarks row (caller's own; readable channels, live messages only). */
export interface Bookmark {
  messageId: common.MessageId;
  channelId: common.ChannelId;
  channelName: string;
  channelType: ChannelType;
  createdAt: common.ISODateTime; // when it was bookmarked
  message: Message;
}

/** GET /reminders row. Delivered as an in-app notification at `remindAt`. */
export interface Reminder {
  id: string;
  messageId: common.MessageId;
  channelId: common.ChannelId;
  channelName: string;
  channelType: ChannelType;
  remindAt: common.ISODateTime;
  createdAt: common.ISODateTime;
  message: Message;
}

/** GET /thread-follows row: a thread root whose new replies notify the caller. */
export interface ThreadFollow {
  messageId: common.MessageId;
  channelId: common.ChannelId;
  createdAt: common.ISODateTime;
}

/** POST /channels/:id/unread result (read cursor moved to just before the message). */
export interface MarkUnreadResponse {
  channelId: common.ChannelId;
  unreadCount: number;
  lastReadMessageId: common.MessageId | null;
}

export interface CreateChannelRequest {
  type: ChannelType;
  visibility?: ChannelVisibility; // defaults to "public"
  name: string;
  topic?: string;
  eventId?: common.EventId; // required when type === "event"
  memberIds?: common.UserId[]; // initial members; for a DM, the other participant(s)
}

export interface UpdateChannelRequest {
  name?: string;
  topic?: string | null;
  archived?: boolean;
  version: number; // optimistic lock
}

// GET /messages?channelId=&cursor=&limit=&threadRootId=&afterMessageId=
// afterMessageId is the RT gap-fill hint (design §8-2 A). Server returns ULID
// ascending when afterMessageId is set; descending page otherwise.
export interface ListMessagesRequest {
  channelId: common.ChannelId;
  cursor?: string;
  limit?: number;
  threadRootId?: common.MessageId;
  afterMessageId?: common.MessageId;
}
export type ListMessagesResponse = common.Paginated<Message>;

export interface PostMessageRequest {
  channelId: common.ChannelId;
  body: string;
  threadRootId?: common.MessageId;
  attachments?: Attachment[];
  clientTempId: string; // echoed back so the optimistic entry can be reconciled
}
export interface PostMessageResponse {
  message: Message;
  clientTempId: string;
}

export interface EditMessageRequest {
  body: string;
  version: number;
}

// Message deletion policy (RBAC-configurable). `hard` erases the row (client drops it
// from the timeline); `tombstone` redacts it in place ("削除されました"). Shape frozen in
// @dub/types (single source); re-exported for the unit's import surface.
export type MessageDeletionMode = chat.MessageDeletionMode;
export type MessageDeletionPolicy = chat.MessageDeletionPolicy;
export type DeletionPolicyResponse = chat.DeletionPolicyResponse;

// DELETE /messages/:id result: how the policy resolved the delete + the tombstone
// (mode "tombstone") or null (mode "hard", the row is gone).
export interface DeleteMessageResult {
  mode: MessageDeletionMode;
  message: Message | null;
}

export interface ReactionToggleRequest {
  emoji: string;
}
// A reaction toggle returns only the affected message's authoritative reaction set
// (not the whole message) — chat-service's ReactionToggleResponse. The client applies
// these onto the existing timeline message (see store/timeline applyReactions).
export interface ReactionToggleResponse {
  messageId: common.MessageId;
  reactions: Reaction[];
}

export interface ReadStateUpdateRequest {
  channelId: common.ChannelId;
  lastReadMessageId: common.MessageId;
}

export interface UnreadSummary {
  channelId: common.ChannelId;
  unreadCount: number;
  lastReadMessageId: common.MessageId | null;
  mentioned: boolean;
}

// A search match: the message plus enough channel context to render + navigate.
export interface SearchHit {
  message: Message;
  channelId: common.ChannelId;
  channelName: string;
  channelType: ChannelType;
}

export interface SearchMessagesRequest {
  q: string;
  channelId?: common.ChannelId; // scope to one channel; omit = workspace-wide
  limit?: number;
}

// GET /unfurl?url= — Slack-style link preview (OGP) resolved server-side
// (chat-service unfurl.ts: SSRF-guarded fetch + 1-day cache). `preview: null` means
// "nothing presentable" (no OGP/title, fetch failed, host blocked) — render no card.
export interface UnfurlPreview {
  url: string; // final (post-redirect) URL
  siteName: string | null;
  title: string | null;
  description: string | null;
  imageUrl: string | null;
}
export interface UnfurlResponse {
  url: string;
  preview: UnfurlPreview | null;
}

// Personal sidebar sections (Slack-style): per user, a channel sits in at most one.
// Unassigned channels stay in the default groups (チャンネル / イベント / ダイレクト).
export interface ChatSection {
  id: string;
  name: string;
  position: number;
  createdAt: common.ISODateTime;
}
export interface ChatSectionList {
  items: ChatSection[]; // position asc
  assignments: Record<common.ChannelId, string>; // channelId -> sectionId
}
export interface UpdateSectionRequest {
  name?: string;
  position?: number;
}

// ---- Slack channel import (admin) — mirrors services/chat-service/src/slack-import.ts ----
// The browser drives a job by POSTing …/step in a loop while the screen is open; a
// reopened screen resumes from the persisted cursor. 412 = SLACK_BOT_TOKEN not set.
export type SlackImportJobStatus = "queued" | "running" | "done" | "failed";
export type SlackImportPhase = "users" | "channel" | "history" | "threads" | "files" | "finalize" | "done";

export interface SlackImportCounters {
  members: number;
  messages: number;
  threadReplies: number;
  reactions: number;
  pins: number;
  files: number;
  filesSkipped: number;
}

export interface SlackImportJob {
  id: string;
  slackChannelId: string;
  slackChannelName: string;
  isPrivate: boolean;
  dubChannelId: common.ChannelId;
  status: SlackImportJobStatus;
  phase: SlackImportPhase;
  counters: SlackImportCounters;
  pending: { threads: number; files: number };
  error: { code: string; message: string } | null;
  /** >0 while parked on a Slack rate limit: wait this long before the next step. */
  retryAfterMs: number;
  createdBy: common.UserId;
  createdAt: common.ISODateTime;
  updatedAt: common.ISODateTime;
  finishedAt: common.ISODateTime | null;
}

export interface SlackChannelOption {
  id: string;
  name: string;
  isPrivate: boolean;
  isArchived: boolean;
  memberCount: number | null;
  /** Latest job for this channel, if it was imported before. */
  job: { id: string; status: SlackImportJobStatus } | null;
}

// ---- Custom emoji — mirrors services/chat-service/src/custom-emoji.ts ----
// A reaction stores the literal ":name:"; when a custom emoji of that name exists it renders
// as its image (an alias renders its target's image). The Slack import is a resumable batch:
// POST { after } -> nextAfter until null. 412 = SLACK_BOT_TOKEN / R2 not configured.
export interface CustomEmoji {
  name: string;
  aliasOf: string | null;
  contentType: string | null;
  source: "slack" | "upload";
  createdAt: common.ISODateTime;
}

export interface EmojiImportResult {
  /** Importable custom emoji in Slack (images + their aliases); null = Slack not reached. */
  total: number | null;
  /** Of `total`, how many are registered now. */
  imported: number;
  /** Rows registered by this call. */
  added: number;
  /** Never importable (aliases of standard emoji, unsafe names). */
  skipped: number;
  /** Images this call could not store. */
  failed: string[];
  /** Cursor for the next call; null = finished. */
  nextAfter: string | null;
  /** >0: Slack rate limit — call again with the same cursor after this long. */
  retryAfterMs: number;
}
