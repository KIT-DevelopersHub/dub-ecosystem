/// <reference lib="dom" />
// Single message row (Slack-style density). Renders:
//  - avatar gutter (full row) or hover-only timestamp (grouped consecutive post)
//  - Md-subset body: text / bold / italic / strike / link / mention / inline
//    code / fenced code blocks
//  - attachments (images inline, files as chips)
//  - reaction pills (+ emoji picker) and a thread reply summary (faces + "N replies")
//  - a hover action bar (react / reply / edit / delete / pin)
//  - inline edit editor (author-only), Enter saves · Shift+Enter newline · Esc cancels;
//    an empty body cannot be saved. The parent can open it too (`editRequested`, used
//    by the Slack "ArrowUp in an empty composer" shortcut) and is told when it closes.
// Edit/delete are gated by authorship + can("chat:moderate") (design §6).
// Deleted messages render as a redacted tombstone. Test-ids preserved for units.
import { useEffect, useRef, useState } from "react";
import { Avatar, Icon, isImeComposing } from "@dub/ui";
import type { common, identity } from "@dub/types";
import type { Message } from "../api/contract";
import { MessageBody } from "./MessageBody";
import { Attachments } from "./Attachments";
import { EmojiPicker } from "./EmojiPicker";
import styles from "../styles/chat.module.css";

export interface MessageItemProps {
  message: Message;
  currentUserId: common.UserId;
  canModerate: boolean;
  grouped?: boolean; // same author + short gap as the previous row → compact
  mentionsMe?: boolean; // highlight the whole row (yellow rail)
  pinned?: boolean;
  resolveUser?: (id: common.UserId) => identity.UserSummary | undefined;
  onToggleReaction?: (id: common.MessageId, emoji: string) => void;
  onSubmitEdit?: (message: Message, body: string) => void | Promise<void>;
  onDelete?: (message: Message) => void; // opens ConfirmDialog upstream
  onReply?: (message: Message) => void; // open/append in the thread pane
  onOpenThread?: (message: Message) => void;
  onTogglePin?: (message: Message) => void;
  // Parent-driven edit (ArrowUp shortcut): rising edge opens the editor when the
  // viewer may edit; `onEditEnd` fires whenever the editor closes (save or cancel).
  editRequested?: boolean;
  onEditEnd?: () => void;
}

// System posts (chat-service `kind: "system"`) carry `authorId: null`. Never return
// null here — a null name reaches @dub/ui <Avatar> whose initials() does name.trim()
// and throws, taking the whole chat screen down via the error boundary.
function nameOf(id: common.UserId | null, resolve?: MessageItemProps["resolveUser"]): string {
  if (id === null) return "システム";
  return resolve?.(id)?.displayName ?? id;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return (parts[0]?.slice(0, 2) ?? "?").toUpperCase();
  return `${parts[0]?.[0] ?? ""}${parts[parts.length - 1]?.[0] ?? ""}`.toUpperCase();
}

function timeShort(iso: string): string {
  return new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

const QUICK_REACTIONS = ["👍", "🎉", "✅"];

export function MessageItem({
  message,
  currentUserId,
  canModerate,
  grouped = false,
  mentionsMe = false,
  pinned = false,
  resolveUser,
  onToggleReaction,
  onSubmitEdit,
  onDelete,
  onReply,
  onOpenThread,
  onTogglePin,
  editRequested = false,
  onEditEnd,
}: MessageItemProps) {
  const isAuthor = message.authorId === currentUserId;
  const isDeleted = message.deletedAt !== null;
  const canEdit = isAuthor && !isDeleted; // authors only — even moderators can't edit others'
  const canDelete = (isAuthor || canModerate) && !isDeleted;
  const authorName = nameOf(message.authorId, resolveUser);
  const authorAvatar = message.authorId ? (resolveUser?.(message.authorId)?.avatarUrl ?? undefined) : undefined;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.body);
  const [saving, setSaving] = useState(false);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const canSave = draft.trim().length > 0 && !saving;

  const startEdit = () => {
    setDraft(message.body);
    setEditing(true);
  };
  const endEdit = () => {
    setEditing(false);
    onEditEnd?.();
  };
  const commitEdit = async () => {
    const next = draft.trim();
    if (!canSave) return; // empty body: keep the editor open, nothing to save
    if (next === message.body) {
      endEdit();
      return;
    }
    setSaving(true);
    try {
      await onSubmitEdit?.(message, next);
    } catch {
      return; // the caller surfaced the error; keep the draft so the user can retry
    } finally {
      setSaving(false);
    }
    endEdit();
  };

  // Parent-requested edit (ArrowUp shortcut): open on the rising edge only, and only
  // when the viewer is allowed to; a request on a non-editable row is a no-op.
  useEffect(() => {
    if (editRequested && canEdit && !editing) startEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequested]);

  // Slack puts the caret at the end of the existing text when the editor opens.
  useEffect(() => {
    if (!editing) return;
    const el = editRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editing]);

  const rowClasses = [
    styles.messageRow,
    grouped ? styles.grouped : "",
    mentionsMe ? styles.mentionsMe : "",
    pinned ? styles.pinnedRow : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rowClasses} data-testid="fe6-timeline-message" data-message-id={message.id}>
      {/* hover action bar */}
      {!isDeleted && !editing && (
        <div className={styles.hoverActions} role="toolbar" aria-label="メッセージ操作">
          <EmojiPicker
            align="right"
            direction="down"
            trigger="😊"
            triggerClassName={styles.hoverAction}
            triggerLabel="リアクションを追加"
            testId="fe6-timeline-react"
            onPick={(e) => onToggleReaction?.(message.id, e)}
          />
          {QUICK_REACTIONS.map((e) => (
            <button
              key={e}
              type="button"
              className={styles.hoverAction}
              aria-label={`${e} を追加`}
              onClick={() => onToggleReaction?.(message.id, e)}
            >
              {e}
            </button>
          ))}
          <button type="button" className={styles.hoverAction} aria-label="スレッドで返信" onClick={() => onReply?.(message)}>
            <Icon name="reply" size="sm" />
          </button>
          {onTogglePin && (
            <button
              type="button"
              className={styles.hoverAction}
              aria-label={pinned ? "ピン留めを解除" : "ピン留め"}
              title={pinned ? "ピン留めを解除" : "ピン留め"}
              data-testid="fe6-timeline-pin"
              onClick={() => onTogglePin(message)}
            >
              <Icon name="pin" size="sm" />
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              className={styles.hoverAction}
              aria-label="編集"
              data-testid="fe6-timeline-edit"
              onClick={startEdit}
            >
              <Icon name="edit" size="sm" />
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              className={styles.hoverAction}
              aria-label="削除"
              data-testid="fe6-timeline-delete"
              onClick={() => onDelete?.(message)}
            >
              <Icon name="trash" size="sm" />
            </button>
          )}
        </div>
      )}

      <div className={styles.avatarCol}>
        {grouped ? (
          <span className={styles.gutterTime} aria-hidden>
            {timeShort(message.createdAt)}
          </span>
        ) : (
          <Avatar name={authorName} src={authorAvatar} size="md" />
        )}
      </div>

      <div className={styles.msgBody}>
        {!grouped && (
          <div className={styles.msgHeader}>
            <span className={styles.author}>{authorName}</span>
            <span className={styles.time}>{timeShort(message.createdAt)}</span>
            {message.editedAt && (
              <span className={styles.editedTag} data-testid="fe6-timeline-edited-tag" title={`${timeShort(message.editedAt)} に編集`}>
                (編集済み)
              </span>
            )}
            {pinned && (
              <span className={styles.pinnedTag} title="ピン留め済み">
                📌 ピン留め
              </span>
            )}
          </div>
        )}

        {isDeleted ? (
          <div className={styles.deleted} data-testid="fe6-timeline-deleted">
            このメッセージは削除されました
          </div>
        ) : editing ? (
          <div className={styles.editBox} data-testid="fe6-timeline-edit-box">
            <textarea
              ref={editRef}
              className={styles.editTextarea}
              value={draft}
              disabled={saving}
              aria-label="メッセージを編集"
              data-testid="fe6-timeline-edit-input"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                // 変換確定 Enter must never save (same IME guard as the composer).
                if (isImeComposing(e)) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  endEdit();
                } else if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void commitEdit();
                }
              }}
            />
            <div className={styles.editActions}>
              <span className={styles.editHint} aria-hidden>
                Enter で保存 · Shift+Enter で改行 · Esc でキャンセル
              </span>
              <button type="button" className={styles.editCancel} data-testid="fe6-timeline-edit-cancel" disabled={saving} onClick={endEdit}>
                キャンセル
              </button>
              <button
                type="button"
                className={styles.editSave}
                data-testid="fe6-timeline-edit-save"
                disabled={!canSave}
                onClick={() => void commitEdit()}
              >
                保存
              </button>
            </div>
          </div>
        ) : (
          <div className={styles.textBody} data-testid="fe6-timeline-body">
            <MessageBody body={message.body} resolveUser={resolveUser} />
            {grouped && message.editedAt && (
              <span className={styles.editedTag} data-testid="fe6-timeline-edited-tag" title={`${timeShort(message.editedAt)} に編集`}>
                {" "}
                (編集済み)
              </span>
            )}
          </div>
        )}

        {!isDeleted && !editing && message.attachments.length > 0 && <Attachments attachments={message.attachments} />}

        {!isDeleted && !editing && message.reactions.length > 0 && (
          <div className={styles.reactionBar}>
            {message.reactions.map((r) => {
              const mine = r.userIds.includes(currentUserId);
              return (
                <button
                  key={r.emoji}
                  type="button"
                  className={`${styles.reaction} ${mine ? styles.mine : ""}`}
                  data-testid="fe6-timeline-reaction"
                  onClick={() => onToggleReaction?.(message.id, r.emoji)}
                >
                  <span>{r.emoji}</span>
                  <span className={styles.reactionCount}>{r.userIds.length}</span>
                </button>
              );
            })}
            <EmojiPicker
              trigger="😊＋"
              triggerClassName={styles.addReaction}
              triggerLabel="リアクションを追加"
              testId="fe6-timeline-add-reaction"
              onPick={(e) => onToggleReaction?.(message.id, e)}
            />
          </div>
        )}

        {!isDeleted && !editing && message.replyCount > 0 && (
          <button type="button" className={styles.threadSummary} onClick={() => onOpenThread?.(message)}>
            <span className={styles.threadFaces} aria-hidden>
              <span className={styles.threadFace} style={{ background: "var(--dub-color-brand-600)" }}>
                {initials(authorName)}
              </span>
            </span>
            <span className={styles.threadCount}>{message.replyCount} 件の返信</span>
            <span className={styles.threadLast}>スレッドを表示</span>
          </button>
        )}
      </div>
    </div>
  );
}
