// Pure timeline reducer — the heart of FE6. No React, no I/O; fully unit-tested.
// Invariant: `messages` is ULID-ascending and deduped by id at all times.
import type { common } from "@dub/types";
import type { Attachment, ChatRealtimeEvent, Message, Reaction } from "../api/contract";
import type { ChannelViewState, PendingMessage } from "../types";

/**
 * Coerce a message into the client Message contract. chat-service's wire Message uses
 * `attachmentFileIds: string[]` + `reactions` as a `Record<emoji, userIds>` and omits
 * `replyCount`, whereas the render layer (MessageItem) reads `attachments[].length`,
 * `reactions[].length` and `replyCount`. Without this, a real server message crashes the
 * app with "Cannot read properties of undefined (reading 'length')". upsertMessage is the
 * single funnel for every server-sourced message into the timeline, so normalizing here
 * covers list/post/edit/react/pin + RT. Idempotent: an already-client-shaped message
 * (mock, RT-constructed, tests) passes through unchanged.
 */
/**
 * Coerce a wire reaction value into the client Reaction[] contract. chat-service sends
 * reactions as a `Record<emoji, userIds>` (on messages and in ReactionToggleResponse),
 * whereas the client renders `Reaction[]` = { emoji, userIds }[]. Accepts either shape.
 */
export function reactionsFromWire(value: Reaction[] | Record<string, common.UserId[]> | undefined): Reaction[] {
  if (Array.isArray(value)) return value;
  return Object.entries(value ?? {}).map(([emoji, userIds]) => ({ emoji, userIds: userIds as common.UserId[] }));
}

export function normalizeMessage(m: Message): Message {
  const wire = m as unknown as {
    attachments?: Attachment[];
    attachmentFileIds?: string[];
    reactions?: Reaction[] | Record<string, common.UserId[]>;
    replyCount?: number;
    threadRootId?: common.MessageId | null;
  };
  const attachments: Attachment[] = Array.isArray(wire.attachments)
    ? wire.attachments
    : (wire.attachmentFileIds ?? []).map((fileId) => ({
        fileId: fileId as common.FileId,
        name: fileId,
        mime: "",
        size: 0,
        url: null,
      }));
  const reactions: Reaction[] = reactionsFromWire(wire.reactions);
  return {
    ...m,
    threadRootId: wire.threadRootId ?? null,
    replyCount: typeof wire.replyCount === "number" ? wire.replyCount : 0,
    reactions,
    attachments,
  };
}

/** Binary-search insert position for a ULID id in an ascending array. */
function lowerBound(messages: Message[], id: string): number {
  let lo = 0;
  let hi = messages.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (messages[mid]!.id < id) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Insert or replace a message keeping ULID order. Returns a new array. */
export function upsertMessage(messages: Message[], msg: Message): Message[] {
  msg = normalizeMessage(msg);
  const at = lowerBound(messages, msg.id);
  const existing = messages[at];
  const next = messages.slice();
  if (existing && existing.id === msg.id) {
    next[at] = msg; // replace (updated/deleted/reaction change or RT echo)
  } else {
    next.splice(at, 0, msg);
  }
  return next;
}

/** Merge an older-history page (any order) without duplicates or gaps. */
export function mergeMessages(messages: Message[], page: Message[]): Message[] {
  let out = messages;
  for (const m of page) out = upsertMessage(out, m);
  return out;
}

/** Tombstone a message in place (kept in timeline, rendered redacted). */
export function markDeleted(messages: Message[], id: common.MessageId, at: common.ISODateTime): Message[] {
  const idx = lowerBound(messages, id);
  const existing = messages[idx];
  if (!existing || existing.id !== id) return messages;
  const next = messages.slice();
  next[idx] = { ...existing, deletedAt: at, body: "", attachments: [] };
  return next;
}

/**
 * Apply an authoritative edit (from PATCH /messages/:id or a message.updated RT frame)
 * onto a loaded message: body + editedAt + version, everything else intact. Idempotent;
 * no-op if the message isn't loaded. Never regresses: a frame older than what we hold
 * (lower version, e.g. a replayed or out-of-order edit) is ignored.
 */
export function applyEdit(
  messages: Message[],
  id: common.MessageId,
  patch: { body: string; editedAt: common.ISODateTime; version: number },
): Message[] {
  const idx = lowerBound(messages, id);
  const m = messages[idx];
  if (!m || m.id !== id || m.deletedAt !== null) return messages;
  if (patch.version < m.version) return messages;
  const next = messages.slice();
  next[idx] = { ...m, body: patch.body, editedAt: patch.editedAt, version: patch.version };
  return next;
}

/** Hard delete: drop a message from the timeline entirely (no tombstone remains). */
export function removeMessage(messages: Message[], id: common.MessageId): Message[] {
  const idx = lowerBound(messages, id);
  const existing = messages[idx];
  if (!existing || existing.id !== id) return messages;
  const next = messages.slice();
  next.splice(idx, 1);
  return next;
}

/** Add an optimistic pending message (design §2-5). */
export function addPending(state: ChannelViewState, pending: PendingMessage): ChannelViewState {
  return { ...state, pending: [...state.pending, pending] };
}

/** Server ack: drop the pending entry and insert the real message. */
export function ackPending(state: ChannelViewState, clientTempId: string, message: Message): ChannelViewState {
  return {
    ...state,
    pending: state.pending.filter((p) => p.clientTempId !== clientTempId),
    messages: upsertMessage(state.messages, message),
  };
}

/** Mark a pending entry failed (offers resend/discard in the UI). */
export function failPending(state: ChannelViewState, clientTempId: string): ChannelViewState {
  return {
    ...state,
    pending: state.pending.map((p) => (p.clientTempId === clientTempId ? { ...p, state: "failed" } : p)),
  };
}

/** Discard a failed/pending entry entirely. */
export function discardPending(state: ChannelViewState, clientTempId: string): ChannelViewState {
  return { ...state, pending: state.pending.filter((p) => p.clientTempId !== clientTempId) };
}

/**
 * Apply a frozen ChatRealtimeEvent to the *currently viewed* channel.
 * - message.created: insert at ULID position; if it echoes one of my own pending
 *   sends (same author + identical body) drop that pending to prevent doubles.
 * - message.deleted: `hard` drops the row entirely; `tombstone` (or a legacy event
 *   with no `mode`) redacts it in place. The mode is set server-side per the policy.
 * - message.updated: replace body/editedAt/version in place (applyEdit; idempotent).
 * - member.added/removed: not a timeline mutation here (memberCount handled by the
 *   channel query); returned state is unchanged for those kinds.
 *
 * `currentUserId` enables the self-echo dedupe. Events for other channels must be
 * routed to unread aggregation (store/unread.ts), not here.
 */
export function applyRealtimeEvent(
  state: ChannelViewState,
  event: ChatRealtimeEvent,
  currentUserId: common.UserId,
): ChannelViewState {
  if (event.channelId !== state.channelId) return state;
  switch (event.kind) {
    case "message.created": {
      // A thread reply belongs in the thread pane, NOT the main timeline. Keep it out of
      // the top-level list and instead bump the root message's reply count live so the
      // "N 件の返信" summary updates without a reload.
      if (event.threadRootId) {
        const idx = lowerBound(state.messages, event.threadRootId);
        const root = state.messages[idx];
        if (!root || root.id !== event.threadRootId) return state;
        const next = state.messages.slice();
        next[idx] = { ...root, replyCount: root.replyCount + 1 };
        return { ...state, messages: next };
      }
      const echoed =
        event.authorId === currentUserId &&
        state.pending.find((p) => p.state !== "failed" && p.request.body === event.body);
      const message: Message = {
        id: event.messageId,
        channelId: event.channelId,
        authorId: event.authorId,
        body: event.body,
        threadRootId: null,
        replyCount: 0,
        reactions: [],
        attachments: [],
        editedAt: null,
        deletedAt: null,
        version: 1,
        createdAt: event.at,
      };
      const pending = echoed
        ? state.pending.filter((p) => p.clientTempId !== echoed.clientTempId)
        : state.pending;
      return { ...state, pending, messages: upsertMessage(state.messages, message) };
    }
    case "message.deleted":
      // `hard` erases the row; `tombstone`/legacy(no mode) redacts it in place.
      return event.mode === "hard"
        ? { ...state, messages: removeMessage(state.messages, event.messageId) }
        : { ...state, messages: markDeleted(state.messages, event.messageId, event.at) };
    case "message.updated":
      // Thread replies live in the thread pane, not this timeline (a reply id is never
      // loaded here, so applyEdit is a no-op for them anyway). Self-echo of my own edit
      // carries the same version as the optimistic reconcile -> idempotent replace.
      {
        const messages = applyEdit(state.messages, event.messageId, {
          body: event.body,
          editedAt: event.editedAt,
          version: event.version,
        });
        return messages === state.messages ? state : { ...state, messages };
      }
    case "member.added":
    case "member.removed":
      return state;
    case "reaction.updated":
      // Converge to the event's authoritative post-toggle reaction set (idempotent:
      // re-applying the same frame is a no-op). The wire carries the emoji->userIds map;
      // reactionsFromWire normalizes it to Reaction[]. Unknown message id -> applyReactions
      // leaves the timeline untouched.
      return { ...state, messages: applyReactions(state.messages, event.messageId, reactionsFromWire(event.reactions)) };
    default: {
      // exhaustiveness guard over the frozen union
      const _never: never = event;
      return _never;
    }
  }
}

/** Toggle a reaction locally for optimistic UI (author-agnostic). */
/**
 * Replace a message's reactions with the server's authoritative set (from a reaction
 * toggle's ReactionToggleResponse). Keeps the message otherwise intact — unlike
 * upsertMessage, which expects a full Message and would corrupt the timeline with a
 * partial `{ messageId, reactions }` payload. No-op if the message isn't loaded.
 */
export function applyReactions(messages: Message[], messageId: common.MessageId, reactions: Reaction[]): Message[] {
  const idx = lowerBound(messages, messageId);
  const m = messages[idx];
  if (!m || m.id !== messageId) return messages;
  const next = messages.slice();
  next[idx] = { ...m, reactions };
  return next;
}

export function toggleReactionLocal(
  messages: Message[],
  id: common.MessageId,
  emoji: string,
  userId: common.UserId,
): Message[] {
  const idx = lowerBound(messages, id);
  const m = messages[idx];
  if (!m || m.id !== id) return messages;
  const reactions = m.reactions.slice();
  const ri = reactions.findIndex((r) => r.emoji === emoji);
  if (ri < 0) {
    reactions.push({ emoji, userIds: [userId] });
  } else {
    const r = reactions[ri]!;
    const has = r.userIds.includes(userId);
    const userIds = has ? r.userIds.filter((u) => u !== userId) : [...r.userIds, userId];
    if (userIds.length === 0) reactions.splice(ri, 1);
    else reactions[ri] = { ...r, userIds };
  }
  const next = messages.slice();
  next[idx] = { ...m, reactions };
  return next;
}
