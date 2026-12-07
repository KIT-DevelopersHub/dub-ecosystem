// Center pane: the dense conversation list — Gmail's signature surface. Each row
// is ~40px: leading checkbox, star toggle, bold sender (unread) / regular (read),
// subject + inline snippet, label chips, and a timestamp that swaps to row
// actions (archive / delete / mark-read) on hover. Bulk selection lifts a toolbar.
import { useEffect, useRef, useState } from "react";
import type { mail } from "@dub/types";
import { Badge, ConfirmDialog, NARROW_VIEWPORT_QUERY, SkeletonList, useMediaQuery } from "@dub/ui";
import {
  NAV_FOLDERS,
  blockTarget,
  displayName,
  latest,
  partitionNudged,
  pendingReplyIds,
  relativeDate,
  replyNudge,
  sentRowPeople,
  sharedRecipientLabel,
  snippet,
  threadMine,
  threadSize,
  threadUnread,
  type Label,
  type MailThreadModel,
} from "./mailModel.ts";
import { MailIcon } from "./icons.tsx";
import { SenderAvatar } from "./SenderAvatar.tsx";
import { LoadErrorState } from "../../../shell/LoadErrorState.tsx";
import { PAGE_SIZE, canSelectAllInView, pageSourceOf, queryActive, selectOrdered, useMailStore, type PagerState, type PageSource } from "./useMailStore.tsx";
import { filtersActive } from "./filters/mailFilters.ts";
import { useBulkAction, useReadState } from "./useReadState.tsx";
import { useSenderBlocks } from "./useSenderBlocks.tsx";
import { useMailViewing } from "../MailProvider.tsx";

// P25: exit-animation two-phase pattern (mirrors fe1 Toast.tsx's `leaving` + EXIT_MS).
// Archive/trash marks the row `leaving` (slide-out + collapse plays via inline styles),
// then the real ARCHIVE/TRASH dispatch — which is what actually drops the thread out of
// `visible` below — fires only after EXIT_MS, keeping the row mounted (and animatable)
// for the whole exit. Keep this in sync with --dub-motion-normal (200ms).
const EXIT_MS = 200;

// File-local reduced-motion check (same shape as fe1 SortableList's helper) — no shared
// hook exists yet, so this stays local per file per Minimal Impact.
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** Confirm "完全に削除" (permanent, per-user, no restore). Returns true to proceed. Kept as a
 *  plain window.confirm so the irreversible action always demands an explicit OK; in a
 *  non-browser (test/SSR) context with no confirm it proceeds so unit tests can drive it. */
export function confirmPurge(count: number): boolean {
  const msg =
    count > 1
      ? `選択した${count}件の会話を完全に削除しますか？\nこの操作は取り消せません（あなたのメールボックスから完全に削除されます）。`
      : "この会話を完全に削除しますか？\nこの操作は取り消せません（あなたのメールボックスから完全に削除されます）。";
  return typeof window === "undefined" || typeof window.confirm !== "function" ? true : window.confirm(msg);
}

function LabelChips({ ids, labels }: { ids: string[]; labels: Label[] }): JSX.Element | null {
  const chips = ids.map((id) => labels.find((l) => l.id === id)).filter((l): l is Label => Boolean(l));
  if (chips.length === 0) return null;
  return (
    <>
      {chips.map((l) => (
        <span
          key={l.id}
          style={{
            fontSize: 11,
            lineHeight: "16px",
            padding: "0 6px",
            borderRadius: "var(--dub-radius-sm)",
            border: `1px solid ${l.color}`,
            color: "var(--dub-color-text-secondary)",
            whiteSpace: "nowrap",
            flexShrink: 0,
          }}
        >
          {l.name}
        </span>
      ))}
    </>
  );
}

function StopClick({ children, onClick, label, testId }: { children: JSX.Element; onClick: () => void; label: string; testId?: string }): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      {...(testId ? { "data-testid": testId } : {})}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={{ all: "unset", cursor: "pointer", display: "inline-flex", padding: 4, borderRadius: "var(--dub-radius-full)" }}
    >
      {children}
    </button>
  );
}

const BULK_VERB: Record<mail.MailBulkAction, string> = { read: "既読にする", unread: "未読にする", archive: "アーカイブ", trash: "ゴミ箱に移動" };

/** Gmail's bar under the toolbar: a checked page offers the whole folder, and the whole folder
 *  can be left again. A link-style button, like this file's other inline controls. */
function SelectAllBar({ text, action, onClick }: { text: string; action: string; onClick: () => void }): JSX.Element {
  return (
    <div
      data-testid="fe2-mail-select-all-bar"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        padding: "8px 12px",
        borderBottom: "1px solid var(--dub-color-border-default)",
        background: "var(--dub-color-surface-sunken, var(--dub-color-surface-base))",
        color: "var(--dub-color-text-secondary)",
        fontSize: "var(--dub-font-size-sm)",
      }}
    >
      <span>{text}</span>
      <button type="button" data-testid="fe2-mail-select-all-bar-action" onClick={onClick} style={{ all: "unset", cursor: "pointer", color: "var(--dub-color-brand-500)", fontWeight: 600 }}>
        {action}
      </button>
    </div>
  );
}

/** Gmail-style "1–50 / 123" range with < > at the toolbar's right edge. Cursor-paged by
 *  conversation: the range is (page index × size) + conversations on this page, and the
 *  total is the server view's conversation count when the gateway reports it. */
function PageNav({ pager, source, loading }: { pager: PagerState; source: PageSource; loading: boolean }): JSX.Element | null {
  const { dispatch } = useMailStore();
  if (pager.count === 0 && pager.stack.length === 0) return null;
  const start = pager.stack.length * PAGE_SIZE + 1;
  const end = start + pager.count - 1;
  const btn = (dir: "prev" | "next", disabled: boolean): JSX.Element => (
    <button
      type="button"
      aria-label={dir === "prev" ? "前へ" : "次へ"}
      data-testid={`fe2-mail-page-${dir}`}
      disabled={disabled}
      onClick={() => dispatch({ type: dir === "prev" ? "PAGE_PREV" : "PAGE_NEXT", source })}
      style={{
        all: "unset",
        display: "inline-flex",
        padding: 6,
        borderRadius: "var(--dub-radius-full)",
        cursor: disabled ? "default" : "pointer",
        color: "var(--dub-color-text-secondary)",
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <MailIcon name={dir === "prev" ? "chevron-left" : "chevron-right"} size={18} />
    </button>
  );
  return (
    <nav aria-label="ページ移動" style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 4 }}>
      <span data-testid="fe2-mail-page-range" aria-live="polite" style={{ fontSize: "var(--dub-font-size-xs)", color: "var(--dub-color-text-secondary)", marginRight: 4 }}>
        {pager.count > 0 ? `${start}–${end}` : `${start - 1}`}
        {typeof pager.total === "number" ? ` / ${pager.total.toLocaleString("ja-JP")}` : null}
      </span>
      {btn("prev", loading || pager.stack.length === 0)}
      {btn("next", loading || pager.next === null)}
    </nav>
  );
}

/** Divider row above a group of threads. Passing `onToggle` makes it a collapse button. */
function SectionHeader({
  title,
  count,
  accent,
  open,
  onToggle,
  testId,
}: {
  title: string;
  count?: number;
  accent?: boolean;
  open?: boolean;
  onToggle?: () => void;
  testId: string;
}): JSX.Element {
  const label = count === undefined ? title : `${title} ${count}件`;
  return (
    <div
      role="row"
      data-testid={testId}
      style={{
        display: "flex",
        alignItems: "center",
        height: 32,
        padding: "0 12px",
        borderBottom: "1px solid var(--dub-color-border-default)",
        borderLeft: `4px solid ${accent ? "var(--dub-color-warning-500)" : "transparent"}`,
        background: "var(--dub-color-surface-raised)",
        fontSize: "var(--dub-font-size-xs)",
        fontWeight: 600,
        color: "var(--dub-color-text-secondary)",
      }}
    >
      {onToggle ? (
        <button
          type="button"
          aria-expanded={open}
          data-testid={`${testId}-toggle`}
          onClick={onToggle}
          style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
        >
          <MailIcon name={open ? "chevron-down" : "chevron-right"} size={16} />
          {label}
        </button>
      ) : (
        label
      )}
    </div>
  );
}

function ThreadRow({
  thread,
  labels,
  leaving,
  narrow,
  now,
  pendingReplies,
  onArchive,
  onTrash,
  onDismissNudge,
}: {
  thread: MailThreadModel;
  labels: Label[];
  leaving: boolean;
  /** Phones: sender and subject stack on two lines; no hover-only actions. */
  narrow: boolean;
  /** Render-time clock for the reply nudge (one per list render). */
  now: Date;
  /** Message-Ids with a scheduled reply pending (suppresses the nudge). */
  pendingReplies: ReadonlySet<string>;
  onArchive: () => void;
  onTrash: () => void;
  /** Rows inside the pinned 返信待ち group get an always-visible 返信不要 control. */
  onDismissNudge?: () => void;
}): JSX.Element {
  const { state, dispatch } = useMailStore();
  const setRead = useReadState();
  // #942: another member's mailbox is read-only — no select / star / archive / delete / read controls.
  const viewingOther = useMailViewing() !== null;
  const [hover, setHover] = useState(false);
  const unread = threadUnread(thread);
  const last = latest(thread);
  const checked = state.checked.has(thread.id);
  const nudge = replyNudge(thread, now, pendingReplies);
  // In 送信済み a row is named after who it went to — "自分, <replier>" once answered (Gmail).
  const sentView = (thread.folder === "sent" || state.folder === "sent") && thread.messages.some((m) => m.outbound);
  const sentPeople = sentView ? sentRowPeople(thread, state.me) : null;
  const people = sentPeople ? sentPeople.avatar : last.from;
  const size = threadSize(thread);
  const cursor = state.cursorId === thread.id;
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cursor) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [cursor]);

  // 返信不要 inside the pinned group: always visible (phones have no hover); on phones it sits
  // under the date so the subject keeps its width. Literal marker survives minification.
  const dismissNudge =
    nudge && onDismissNudge && !viewingOther ? (
      <span data-reply-nudge-dismiss="fe2-mail-reply-nudge-dismiss" style={{ display: "contents" }}>
        <StopClick label="返信不要にする" testId="fe2-mail-reply-nudge-dismiss-row" onClick={onDismissNudge}>
          <span
            style={{
              flexShrink: 0,
              whiteSpace: "nowrap",
              padding: "var(--dub-space-1) var(--dub-space-3)",
              border: "1px solid var(--dub-color-border-default)",
              borderRadius: "var(--dub-radius-full)",
              fontSize: "var(--dub-font-size-xs)",
              color: "var(--dub-color-text-secondary)",
              background: "var(--dub-color-surface-base)",
            }}
          >
            返信不要
          </span>
        </StopClick>
      </span>
    ) : null;

  // P25: `data-thread-row` is a static marker (literal string, survives minification) so a
  // live-deploy check can grep the built bundle for this row without depending on RTL testids.
  return (
    <div
      ref={rowRef}
      role="row"
      data-testid="fe2-mail-inbox-item"
      data-thread-row="fe2-mail-thread-row"
      data-cursor={cursor ? "true" : undefined}
      data-leaving={leaving ? "true" : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={() => dispatch({ type: "OPEN_THREAD", id: thread.id })}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        height: leaving ? 0 : narrow ? 64 : 40,
        padding: "0 12px 0 8px",
        cursor: leaving ? "default" : "pointer",
        overflow: "hidden",
        opacity: leaving ? 0 : 1,
        transform: leaving ? "translateX(24px)" : "translateX(0)",
        pointerEvents: leaving ? "none" : "auto",
        borderBottomWidth: leaving ? 0 : 1,
        borderBottomStyle: "solid",
        borderBottomColor: "var(--dub-color-border-default)",
        transition:
          "opacity var(--dub-motion-normal) var(--dub-motion-easing), " +
          "transform var(--dub-motion-normal) var(--dub-motion-easing), " +
          "height var(--dub-motion-normal) var(--dub-motion-easing), " +
          "border-bottom-width var(--dub-motion-normal) var(--dub-motion-easing)",
        background: checked
          ? "var(--dub-color-brand-50)"
          : unread
            ? "var(--dub-color-surface-base)"
            : "var(--dub-color-surface-sunken)",
        boxShadow: cursor ? "inset 3px 0 0 var(--dub-color-brand-500)" : hover && !leaving ? "inset 1px 0 0 var(--dub-color-border-strong), var(--dub-shadow-sm)" : "none",
      }}
    >
      {viewingOther ? null : (
      <StopClick label={checked ? "選択を解除" : "スレッドを選択"} onClick={() => dispatch({ type: "TOGGLE_CHECK", id: thread.id })}>
        <span
          aria-hidden
          style={{
            width: 16,
            height: 16,
            borderRadius: 3,
            border: `2px solid ${checked ? "var(--dub-color-brand-500)" : "var(--dub-color-border-strong)"}`,
            background: checked ? "var(--dub-color-brand-500)" : "transparent",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#fff",
          }}
        >
          {checked ? <MailIcon name="check" size={12} /> : null}
        </span>
      </StopClick>
      )}

      {viewingOther ? null : (
      <StopClick
        label={thread.starred ? "スターを外す" : "スターを付ける"}
        testId="fe2-mail-star"
        onClick={() => dispatch({ type: "TOGGLE_STAR", id: thread.id })}
      >
        <MailIcon
          name={thread.starred ? "star-filled" : "star"}
          size={18}
          style={{ color: thread.starred ? "#f4b400" : "var(--dub-color-text-muted)" }}
        />
      </StopClick>
      )}

      <SenderAvatar p={people} size={24} fontSize={12} />

      {/* Phones stack sender over subject so neither collapses to nothing. */}
      <span style={narrow ? { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 } : { display: "contents" }}>
        <span
          style={{
            width: narrow ? "auto" : 168,
            flexShrink: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: "var(--dub-font-size-sm)",
            fontWeight: unread ? 700 : 400,
            color: "var(--dub-color-text-primary)",
          }}
        >
          {sentPeople ? sentPeople.label : displayName(people)}
          {size > 1 ? (
            <span data-testid="fe2-mail-thread-count" style={{ color: "var(--dub-color-text-muted)", fontWeight: 400 }}> {size}</span>
          ) : null}
        </span>

        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: "var(--dub-font-size-sm)",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          {threadMine(thread) ? null : (
            <span style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
              <Badge tone="info" testId="fe2-mail-shared-chip">{sharedRecipientLabel(thread)}</Badge>
            </span>
          )}
          {/* すべてのメール mixes archived and inbox mail; the chip tells them apart (Gmail). */}
          {state.folder === "all" && thread.folder === "inbox" ? (
            <span style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
              <Badge tone="neutral" testId="fe2-mail-inbox-chip">受信トレイ</Badge>
            </span>
          ) : null}
          <LabelChips ids={thread.labels} labels={labels} />
          {/* Subject yields width (ellipsis) so the nudge badge after it never gets clipped. */}
          <span
            style={{
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontWeight: unread ? 700 : 400,
              color: "var(--dub-color-text-primary)",
            }}
          >
            {thread.subject}
          </span>
          {nudge ? (
            // Literal marker survives minification so verify:live can grep the bundle.
            <span data-reply-nudge="fe2-mail-reply-nudge" style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
              <Badge tone="warning" testId="fe2-mail-reply-nudge">
                {`${nudge.days}日前・未返信`}
              </Badge>
            </span>
          ) : null}
          <span style={{ color: "var(--dub-color-text-muted)", fontWeight: 400, overflow: "hidden", textOverflow: "ellipsis" }}>
            {" — "}
            {snippet(last.body, 80)}
          </span>
        </span>
      </span>

      {narrow ? null : dismissNudge}

      <span
        style={{
          flexShrink: 0,
          display: "inline-flex",
          flexDirection: narrow ? "column" : "row",
          alignItems: narrow ? "flex-end" : "center",
          justifyContent: "flex-end",
          gap: "var(--dub-space-1)",
          minWidth: narrow ? 0 : 96,
        }}
      >
        {hover && !narrow && !viewingOther ? (
          <span style={{ display: "inline-flex", gap: 2, color: "var(--dub-color-text-secondary)" }}>
            {state.folder === "trash" ? (
              <>
                <StopClick label="受信トレイに戻す" testId="fe2-mail-restore" onClick={() => dispatch({ type: "RESTORE", ids: [thread.id] })}>
                  <MailIcon name="inbox" size={18} />
                </StopClick>
                <StopClick
                  label="完全に削除"
                  testId="fe2-mail-purge"
                  onClick={() => confirmPurge(1) && dispatch({ type: "PURGE", ids: [thread.id] })}
                >
                  <MailIcon name="delete-forever" size={18} style={{ color: "var(--dub-color-danger-500, #d93025)" }} />
                </StopClick>
              </>
            ) : (
              <>
                {thread.folder === "archive" ? (
                  <StopClick
                    label="受信トレイに移動"
                    testId="fe2-mail-move-inbox"
                    onClick={() => dispatch({ type: "RESTORE", ids: [thread.id], label: "受信トレイに移動しました" })}
                  >
                    <MailIcon name="inbox" size={18} />
                  </StopClick>
                ) : (
                  <StopClick label="アーカイブ" testId="fe2-mail-archive" onClick={onArchive}>
                    <MailIcon name="archive" size={18} />
                  </StopClick>
                )}
                <StopClick label="削除" testId="fe2-mail-trash" onClick={onTrash}>
                  <MailIcon name="trash" size={18} />
                </StopClick>
              </>
            )}
            {threadMine(thread) ? (
              <StopClick
                label={unread ? "既読にする" : "未読にする"}
                onClick={() => setRead([thread.id], unread)}
              >
                <MailIcon name={unread ? "mail-open" : "inbox"} size={18} />
              </StopClick>
            ) : null}
          </span>
        ) : (
          <span
            style={{
              fontSize: "var(--dub-font-size-xs)",
              fontWeight: unread ? 700 : 400,
              color: unread ? "var(--dub-color-text-primary)" : "var(--dub-color-text-muted)",
            }}
          >
            {relativeDate(last.date)}
          </span>
        )}
        {narrow ? dismissNudge : null}
      </span>
    </div>
  );
}

function RefreshButton(): JSX.Element {
  const { dispatch } = useMailStore();
  return (
    <button
      type="button"
      aria-label="更新"
      data-testid="fe2-mail-refresh"
      onClick={() => dispatch({ type: "REQUEST_SYNC" })}
      style={{ all: "unset", cursor: "pointer", color: "var(--dub-color-text-secondary)", padding: 4 }}
    >
      <MailIcon name="refresh" size={18} />
    </button>
  );
}

export function ThreadList(): JSX.Element {
  const { state, dispatch } = useMailStore();
  const viewingOther = useMailViewing() !== null;
  const setRead = useReadState();
  const bulkAction = useBulkAction();
  const { blockMany } = useSenderBlocks();
  const [pendingBulk, setPendingBulk] = useState<mail.MailBulkAction | null>(null);
  const [pendingBlock, setPendingBlock] = useState<string[]>([]);
  const narrow = useMediaQuery(NARROW_VIEWPORT_QUERY);
  const now = new Date();
  const pendingReplies = pendingReplyIds(state.scheduled);
  const [nudgeOpen, setNudgeOpen] = useState(true);
  const [leavingIds, setLeavingIds] = useState<Set<string>>(new Set());
  const leaveTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = leaveTimers.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  // P25: reduced-motion skips straight to the real (today's instant) dispatch. Otherwise
  // mark `ids` leaving so ThreadRow can play its slide-out/collapse, and only fire the real
  // ARCHIVE/TRASH dispatch (which drops the thread out of `visible`) after EXIT_MS. Ids
  // already leaving are ignored defensively (bulk toolbar has no per-row pointerEvents guard).
  function beginLeave(ids: string[], type: "ARCHIVE" | "TRASH"): void {
    if (prefersReducedMotion()) {
      dispatch({ type, ids });
      return;
    }
    const fresh = ids.filter((id) => !leavingIds.has(id));
    if (fresh.length === 0) return;
    setLeavingIds((prev) => {
      const next = new Set(prev);
      fresh.forEach((id) => next.add(id));
      return next;
    });
    const timer = setTimeout(() => {
      dispatch({ type, ids: fresh });
      setLeavingIds((prev) => {
        const next = new Set(prev);
        fresh.forEach((id) => next.delete(id));
        return next;
      });
      fresh.forEach((id) => leaveTimers.current.delete(id));
    }, EXIT_MS);
    fresh.forEach((id) => leaveTimers.current.set(id, timer));
  }

  // 完全に削除 (purged) threads never show. With a search active this is the client
  // pre-filter plus the server matches (see selectVisible / useMailSync).
  const visible = selectOrdered(state, now);
  const searching = queryActive(state);
  const search = state.searchResults;
  const searchPending = searching && (search.status === "loading" || search.status === "loadingMore");
  const canLoadMore = searching && search.status === "done" && (search.next.inbox !== null || search.next.sent !== null);

  // Inbox only: unanswered mail is pinned on top so it can't sink under newer arrivals.
  const { nudged, rest } =
    state.folder === "inbox" && !state.labelFilter && !searching
      ? partitionNudged(visible, now, pendingReplies)
      : { nudged: [], rest: visible };
  const renderRow = (t: MailThreadModel, pinned = false): JSX.Element => (
    <ThreadRow
      key={t.id}
      thread={t}
      labels={state.labels}
      leaving={leavingIds.has(t.id)}
      narrow={narrow}
      now={now}
      pendingReplies={pendingReplies}
      onArchive={() => beginLeave([t.id], "ARCHIVE")}
      onTrash={() => beginLeave([t.id], "TRASH")}
      {...(pinned && !viewingOther ? { onDismissNudge: () => dispatch({ type: "DISMISS_NUDGE", ids: [t.id] }) } : {})}
    />
  );

  // Bulk actions only reach rows on screen (a collapsed 返信待ち group is off-limits).
  const shown = nudgeOpen ? [...nudged, ...rest] : rest;
  const allChecked = shown.length > 0 && shown.every((t) => state.checked.has(t.id));
  const someChecked = state.checked.size > 0;
  const checkedInView = shown.filter((t) => state.checked.has(t.id)).map((t) => t.id);
  const archivedInView = shown.filter((t) => state.checked.has(t.id) && t.folder === "archive").map((t) => t.id);
  const folderLabel = NAV_FOLDERS.find((f) => f.id === state.folder)?.label ?? "このフォルダ";
  const viewTotal = state.pager.inbox.total ?? 0;
  const pageChecked = allChecked && canSelectAllInView(state) && viewTotal > shown.length;
  const allInView = state.allInView && pageChecked;
  const me = state.me.email.trim().toLowerCase();
  const blockableSenders = [
    ...new Set(
      shown
        .filter((t) => state.checked.has(t.id) && !t.blocked)
        .flatMap((t) => blockTarget(t)?.email.trim().toLowerCase() ?? [])
        .filter((email) => email !== me),
    ),
  ];

  return (
    <section
      data-testid="fe2-mail-inbox"
      style={{
        flex: 1,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        background: "var(--dub-color-surface-base)",
        border: "1px solid var(--dub-color-border-default)",
        borderRadius: "var(--dub-radius-lg)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          height: 44,
          padding: "0 12px 0 8px",
          borderBottom: "1px solid var(--dub-color-border-default)",
        }}
      >
        {viewingOther ? null : (
        <StopClick
          label={allChecked ? "全選択を解除" : "すべて選択"}
          testId="fe2-mail-select-all"
          onClick={() =>
            allChecked || someChecked ? dispatch({ type: "CLEAR_CHECKS" }) : dispatch({ type: "CHECK_ALL", ids: shown.map((t) => t.id) })
          }
        >
          <span
            aria-hidden
            style={{
              width: 16,
              height: 16,
              borderRadius: 3,
              border: `2px solid ${allChecked || someChecked ? "var(--dub-color-brand-500)" : "var(--dub-color-border-strong)"}`,
              background: allChecked ? "var(--dub-color-brand-500)" : "transparent",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#fff",
            }}
          >
            {allChecked ? <MailIcon name="check" size={12} /> : someChecked ? <MailIcon name="minus" size={12} style={{ color: "var(--dub-color-brand-500)" }} /> : null}
          </span>
        </StopClick>
        )}

        {viewingOther ? (
          <RefreshButton />
        ) : allInView ? (
          <div style={{ display: "flex", alignItems: "center", gap: 4, color: "var(--dub-color-text-secondary)" }}>
            {state.folder === "trash" ? null : (
              <>
                <StopClick label="すべてアーカイブ" testId="fe2-mail-archive-all" onClick={() => setPendingBulk("archive")}>
                  <MailIcon name="archive" size={18} />
                </StopClick>
                <StopClick label="すべて削除" testId="fe2-mail-trash-all" onClick={() => setPendingBulk("trash")}>
                  <MailIcon name="trash" size={18} />
                </StopClick>
              </>
            )}
            <StopClick label="すべて既読にする" testId="fe2-mail-read-all" onClick={() => setPendingBulk("read")}>
              <MailIcon name="mail-open" size={18} />
            </StopClick>
            <StopClick label="すべて未読にする" testId="fe2-mail-unread-all" onClick={() => setPendingBulk("unread")}>
              <MailIcon name="inbox" size={18} />
            </StopClick>
            <span style={{ fontSize: "var(--dub-font-size-xs)", marginLeft: 4 }}>全{viewTotal}件を選択中</span>
          </div>
        ) : someChecked ? (
          <div style={{ display: "flex", alignItems: "center", gap: 4, color: "var(--dub-color-text-secondary)" }}>
            {state.folder === "trash" ? (
              <>
                <StopClick label="選択を受信トレイに戻す" testId="fe2-mail-restore-bulk" onClick={() => dispatch({ type: "RESTORE", ids: checkedInView })}>
                  <MailIcon name="inbox" size={18} />
                </StopClick>
                <StopClick
                  label="選択を完全に削除"
                  testId="fe2-mail-purge-bulk"
                  onClick={() => confirmPurge(checkedInView.length) && dispatch({ type: "PURGE", ids: checkedInView })}
                >
                  <MailIcon name="delete-forever" size={18} style={{ color: "var(--dub-color-danger-500, #d93025)" }} />
                </StopClick>
              </>
            ) : (
              <>
                {archivedInView.length > 0 ? (
                  <StopClick
                    label="選択を受信トレイに移動"
                    testId="fe2-mail-move-inbox-bulk"
                    onClick={() => dispatch({ type: "RESTORE", ids: archivedInView, label: "受信トレイに移動しました" })}
                  >
                    <MailIcon name="inbox" size={18} />
                  </StopClick>
                ) : null}
                {archivedInView.length < checkedInView.length ? (
                  <StopClick label="選択をアーカイブ" onClick={() => beginLeave(checkedInView.filter((id) => !archivedInView.includes(id)), "ARCHIVE")}>
                    <MailIcon name="archive" size={18} />
                  </StopClick>
                ) : null}
                <StopClick label="選択を削除" onClick={() => beginLeave(checkedInView, "TRASH")}>
                  <MailIcon name="trash" size={18} />
                </StopClick>
              </>
            )}
            {state.folder !== "trash" && blockableSenders.length > 0 ? (
              <StopClick label="選択の送信者をブロック" testId="fe2-mail-block-bulk" onClick={() => setPendingBlock(blockableSenders)}>
                <MailIcon name="block" size={18} />
              </StopClick>
            ) : null}
            <StopClick label="選択を既読にする" testId="fe2-mail-read-bulk" onClick={() => setRead(checkedInView, true)}>
              <MailIcon name="mail-open" size={18} />
            </StopClick>
            <StopClick label="選択を未読にする" testId="fe2-mail-unread-bulk" onClick={() => setRead(checkedInView, false)}>
              <MailIcon name="inbox" size={18} />
            </StopClick>
            <span style={{ fontSize: "var(--dub-font-size-xs)", marginLeft: 4 }}>{state.checked.size}件を選択中</span>
          </div>
        ) : (
          <RefreshButton />
        )}
        {/* The selection tools need the width on a phone; the pager comes back with it cleared. */}
        {searching || (narrow && someChecked) ? null : <PageNav pager={state.pager[pageSourceOf(state.folder)]} source={pageSourceOf(state.folder)} loading={state.listLoading} />}
      </div>
      {viewingOther ? null : allInView ? (
        <SelectAllBar text={`${folderLabel}の全${viewTotal}件を選択中です。`} action="選択を解除" onClick={() => dispatch({ type: "CLEAR_CHECKS" })} />
      ) : pageChecked ? (
        <SelectAllBar text={`このページの${shown.length}件を選択中です。`} action={`${folderLabel}の全${viewTotal}件を選択`} onClick={() => dispatch({ type: "SELECT_ALL_IN_VIEW" })} />
      ) : null}
      <ConfirmDialog
        open={pendingBulk !== null}
        title={`全${viewTotal}件を${pendingBulk ? BULK_VERB[pendingBulk] : ""}`}
        message={`${folderLabel}のすべての会話が対象です。他のページの会話も含まれ、まとめて元に戻すことはできません。`}
        confirmLabel="実行する"
        testId="fe2-mail-bulk-confirm"
        onCancel={() => setPendingBulk(null)}
        onConfirm={() => {
          if (pendingBulk) bulkAction(pendingBulk);
          setPendingBulk(null);
        }}
      />
      <ConfirmDialog
        open={pendingBlock.length > 0}
        title={`${pendingBlock.length}件の送信者をブロックしますか？`}
        message={`${pendingBlock.slice(0, 5).join("、")}${pendingBlock.length > 5 ? ` ほか${pendingBlock.length - 5}件` : ""} から届くメールは受信トレイに表示されず、「ブロック済み」に振り分けられます。メールは削除されず、いつでも解除できます。`}
        confirmLabel="ブロックする"
        danger
        testId="fe2-mail-block-bulk-confirm"
        onCancel={() => setPendingBlock([])}
        onConfirm={() => {
          blockMany(pendingBlock);
          setPendingBlock([]);
          dispatch({ type: "CLEAR_CHECKS" });
        }}
      />

      {state.listLoading && !searching ? (
        <div data-testid="fe2-mail-list-loading" style={{ flex: 1, overflowY: "auto", padding: "8px 12px" }}>
          <SkeletonList rows={8} avatar />
        </div>
      ) : searching && visible.length === 0 && searchPending ? (
        <div data-testid="fe2-mail-search-loading" aria-busy="true" style={{ flex: 1, overflowY: "auto", padding: "8px 12px" }}>
          <SkeletonList rows={6} avatar />
        </div>
      ) : searching && visible.length === 0 ? (
        <div
          data-testid="fe2-mail-search-empty"
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            color: "var(--dub-color-text-muted)",
            padding: 48,
          }}
        >
          <MailIcon name="search" size={48} style={{ opacity: 0.4 }} />
          <div style={{ fontSize: "var(--dub-font-size-md)", fontWeight: 600 }}>見つかりませんでした</div>
          <div style={{ fontSize: "var(--dub-font-size-sm)" }}>
            {search.status === "failed" ? "検索に失敗しました。時間をおいてもう一度お試しください。" : state.search.trim() ? `「${state.search.trim()}」${filtersActive(state.filters) ? "と絞り込み条件" : ""}に一致するメールはありません。` : "絞り込み条件に一致するメールはありません。"}
          </div>
        </div>
      ) : visible.length === 0 && state.listError ? (
        // Load failed: an error + 再試行, not "メールはありません" (#855).
        <div style={{ flex: 1, overflowY: "auto", padding: 24 }}>
          <LoadErrorState
            error={state.listError}
            subject="メール"
            onRetry={() => dispatch({ type: "RETRY_LIST" })}
            testId="fe2-mail-list-error"
          />
        </div>
      ) : visible.length === 0 ? (
        <div
          data-testid="fe2-mail-inbox-empty"
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            color: "var(--dub-color-text-muted)",
            padding: 48,
          }}
        >
          <MailIcon name="mail-open" size={48} style={{ opacity: 0.4 }} />
          <div style={{ fontSize: "var(--dub-font-size-md)", fontWeight: 600 }}>
            {state.folder === "blocked" ? "ブロック済みのメールはありません" : "メールはありません"}
          </div>
          <div style={{ fontSize: "var(--dub-font-size-sm)" }}>
            {state.folder === "blocked" ? "ブロックした送信者からのメールはここに表示されます。" : "該当するスレッドが見つかりませんでした。"}
          </div>
        </div>
      ) : (
        <div role="rowgroup" style={{ flex: 1, overflowY: "auto" }}>
          {nudged.length > 0 ? (
            // Literal marker survives minification so verify:live can grep the bundle.
            <div data-reply-nudge-pinned="fe2-mail-reply-nudge-pinned" style={{ display: "contents" }}>
              <SectionHeader
                title="返信待ち"
                count={nudged.length}
                accent
                open={nudgeOpen}
                onToggle={() => setNudgeOpen((o) => !o)}
                testId="fe2-mail-nudge-section"
              />
              {nudgeOpen ? nudged.map((t) => renderRow(t, true)) : null}
              {rest.length > 0 ? <SectionHeader title="その他" testId="fe2-mail-rest-section" /> : null}
            </div>
          ) : null}
          {rest.map((t) => renderRow(t))}
          {searchPending ? (
            <div data-testid="fe2-mail-search-loading" aria-busy="true" style={{ padding: "8px 12px" }}>
              <SkeletonList rows={3} avatar />
            </div>
          ) : canLoadMore ? (
            <div style={{ display: "flex", justifyContent: "center", padding: 16 }}>
              <button
                type="button"
                data-testid="fe2-mail-search-more"
                onClick={() => dispatch({ type: "SEARCH_MORE" })}
                style={{
                  all: "unset",
                  cursor: "pointer",
                  padding: "8px 16px",
                  borderRadius: "var(--dub-radius-full)",
                  border: "1px solid var(--dub-color-border-default)",
                  color: "var(--dub-color-text-secondary)",
                  fontSize: "var(--dub-font-size-sm)",
                }}
              >
                さらに読み込む
              </button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
