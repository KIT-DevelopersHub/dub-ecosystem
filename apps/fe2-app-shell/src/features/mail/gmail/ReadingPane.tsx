// Reading pane: the opened conversation. Older messages collapse to a one-line
// summary (Gmail behaviour); the newest stays expanded. Header carries the
// subject, star and archive/delete actions; each message shows a round sender
// avatar, participants and full body. Reply / reply-all / forward open a prefilled
// floating compose; a trailing inline reply box appends to the thread in place.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { EmailAddressSelect } from "@dub/app-ui";
import { Badge, Button } from "@dub/ui";
import type { mail } from "@dub/types";
import { isImageType } from "../attach.ts";
import {
  addressCandidates,
  displayName,
  fullDate,
  pendingReplyIds,
  replyPlan,
  replyNudge,
  sharedRecipientLabel,
  snippet,
  threadMine,
  threadUnread,
  type Label,
  type MailMsg,
  type MailPerson,
  type MailThreadModel,
} from "./mailModel.ts";
import { MailIcon } from "./icons.tsx";
import { SenderAvatar, recipientIcon } from "./SenderAvatar.tsx";
import { MessageDetailsDialog, ownAddresses, recipientSummary } from "./MessageDetails.tsx";
import { confirmPurge } from "./ThreadList.tsx";
import { BlockSenderMenu, BlockedBanner } from "./BlockedSenders.tsx";
import { composing, uid, useMailStore, type ComposeState } from "./useMailStore.tsx";
import { useReadState } from "./useReadState.tsx";
import { useServerDraft } from "./useServerDraft.ts";
import { openDraft } from "./DraftList.tsx";
import { HtmlMailBody, safeMailHtml, usedContentIds } from "./HtmlMailBody.tsx";
import { shortcutsBlocked } from "./shortcuts.ts";
import styles from "./replyNudge.module.css";
import inlineStyles from "./InlineReply.module.css";
import { SchedulePicker } from "./SchedulePicker.tsx";
import { TemplatePicker } from "./TemplatePicker.tsx";
import { deliver } from "./sendMail.ts";
import { AttachmentErrors, AttachmentTray } from "../AttachmentTray.tsx";
import { AttachmentPreview } from "../AttachmentPreview.tsx";
import { useComposeAttachments } from "../useComposeAttachments.tsx";
import { useCanCompose, useMailApi, useMailViewing } from "../MailProvider.tsx";
import { LinkifiedText } from "../MailBody.tsx";
import { SponsorMailLink } from "../../sponsor/SponsorMailLink.tsx";
import { formatBytes, newIdempotencyKey, parseRecipients, saveBlob } from "../mailApi.tsx";

const addressLine = (ps: MailPerson[]): string => ps.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join(", ");

/** Gmail's forward header above the original text. */
function forwardBody(msg: MailMsg, subject: string): string {
  const lines = [
    "---------- Forwarded message ---------",
    `From: ${addressLine([msg.from])}`,
    `Date: ${fullDate(msg.date)}`,
    `Subject: ${subject}`,
    `To: ${addressLine(msg.to)}`,
    ...(msg.cc && msg.cc.length > 0 ? [`Cc: ${addressLine(msg.cc)}`] : []),
  ];
  return `\n\n${lines.join("\n")}\n\n${msg.body}`;
}

function quote(msg: MailMsg): string {
  const when = fullDate(msg.date);
  const who = displayName(msg.from);
  const quoted = msg.body
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return `\n\n${when} ${who} <${msg.from.email}>:\n${quoted}`;
}

/** Attachment strip inside an open message. A "stored" attachment downloads its R2 body
 *  via the session-authorized MailApi; a non-stored one (too large / message truncated,
 *  改善#2) shows as a disabled chip with the reason so the file is never silently dropped.
 *  kind picks the gateway route: our own sent message -> "sent", received -> "messages". */
/** Inline thumbnail for a STORED image attachment (Gmail shows images inline). Lazy-fetches
 *  the R2 bytes via the session-authorized MailApi on mount, renders the image, and clicking
 *  it downloads the original. Object URL revoked on unmount. Falls back silently if the fetch
 *  fails (the generic download chip below still covers it). */
function InlineImage({ msg, att, kind }: { msg: MailMsg; att: mail.MailAttachment; kind: "messages" | "sent" }): JSX.Element {
  const mailApi = useMailApi();
  const { dispatch } = useMailStore();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    void (async () => {
      try {
        const blob = await mailApi.downloadAttachment(kind, msg.id, att.id);
        if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
        url = URL.createObjectURL(blob);
        if (alive) setSrc(url);
        else URL.revokeObjectURL(url);
      } catch {
        /* fall back to the download chip */
      }
    })();
    return () => {
      alive = false;
      if (url && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
    };
  }, [mailApi, msg.id, att.id, kind]);

  const save = async (): Promise<void> => {
    try {
      const blob = await mailApi.downloadAttachment(kind, msg.id, att.id);
      saveBlob(blob, att.filename);
    } catch {
      dispatch({ type: "BLOCK_NOTICE", notice: { status: "failed", text: `${att.filename} をダウンロードできませんでした` } });
    }
  };
  return (
    <button
      type="button"
      data-testid="fe2-mail-attachment-image"
      aria-label={`${att.filename} をダウンロード`}
      title={att.filename}
      onClick={() => void save()}
      style={{
        all: "unset",
        cursor: "pointer",
        display: "flex",
        flexDirection: "column",
        width: 200,
        borderRadius: "var(--dub-radius-md)",
        border: "1px solid var(--dub-color-border-default)",
        overflow: "hidden",
        background: "var(--dub-color-surface-sunken)",
      }}
    >
      <span style={{ height: 130, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
        {src ? (
          <img src={src} alt={att.filename} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <MailIcon name="image" size={28} style={{ color: "var(--dub-color-text-muted)" }} />
        )}
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", fontSize: "var(--dub-font-size-xs)", color: "var(--dub-color-text-secondary)" }}>
        <MailIcon name="download" size={14} />
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{att.filename}</span>
        <span style={{ color: "var(--dub-color-text-muted)", flexShrink: 0 }}>{formatBytes(att.sizeBytes)}</span>
      </span>
    </button>
  );
}

function Attachments({ msg, inBody }: { msg: MailMsg; inBody: ReadonlySet<string> }): JSX.Element | null {
  const mailApi = useMailApi();
  const { dispatch } = useMailStore();
  const [busy, setBusy] = useState<string | null>(null);
  const list = (msg.attachments ?? []).filter((a) => !inBody.has(a.id));
  if (list.length === 0) return null;
  const kind: "messages" | "sent" = msg.outbound ? "sent" : "messages";
  const download = async (att: mail.MailAttachment): Promise<void> => {
    setBusy(att.id);
    try {
      const blob = await mailApi.downloadAttachment(kind, msg.id, att.id);
      saveBlob(blob, att.filename);
    } catch {
      // The chip stays enabled for a retry.
      dispatch({ type: "BLOCK_NOTICE", notice: { status: "failed", text: `${att.filename} をダウンロードできませんでした` } });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div
      data-testid="fe2-mail-attachments"
      style={{ marginTop: 16, marginLeft: 48, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-start" }}
    >
      {list.map((a) => {
        const dropped = a.status !== undefined && a.status !== "stored";
        const reason = a.status === "dropped_too_large" ? "サイズ超過のため保存されませんでした" : a.status === "dropped_truncated" ? "メール全体が大きすぎて取得できませんでした" : "";
        // Stored images render as an inline thumbnail (Gmail parity); everything else — and any
        // dropped attachment — stays a compact download/disabled chip.
        if (!dropped && isImageType(a.contentType)) {
          return <InlineImage key={a.id} msg={msg} att={a} kind={kind} />;
        }
        return (
          <button
            key={a.id}
            type="button"
            data-testid="fe2-mail-attachment"
            disabled={dropped || busy === a.id}
            aria-label={dropped ? `${a.filename}（${reason}）` : `${a.filename} をダウンロード`}
            title={dropped ? reason : a.filename}
            onClick={dropped ? undefined : () => void download(a)}
            style={{
              all: "unset",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 12px",
              borderRadius: "var(--dub-radius-md)",
              border: `1px solid ${dropped ? "var(--dub-color-border-default)" : "var(--dub-color-border-strong)"}`,
              cursor: dropped ? "not-allowed" : "pointer",
              opacity: dropped || busy === a.id ? 0.6 : 1,
              fontSize: "var(--dub-font-size-sm)",
              color: dropped ? "var(--dub-color-text-muted)" : "var(--dub-color-text-secondary)",
              maxWidth: 260,
            }}
          >
            <MailIcon name={dropped ? "alert" : "paperclip"} size={16} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.filename}</span>
            <span style={{ color: "var(--dub-color-text-muted)", flexShrink: 0 }}>
              {dropped ? reason : formatBytes(a.sizeBytes)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function MessageBlock({
  msg,
  defaultOpen,
  subject,
  own,
}: {
  msg: MailMsg;
  defaultOpen: boolean;
  subject: string;
  own: ReadonlySet<string>;
}): JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  const [details, setDetails] = useState(false);
  const safeHtml = useMemo(() => (msg.html ? safeMailHtml(msg.html, false) : null), [msg.html]);
  // Inline images need no chip, unless they failed to load: the chip is then the only way in.
  const [failedInline, setFailedInline] = useState<ReadonlySet<string>>(new Set());
  const inBody = useMemo(() => {
    const used = safeHtml ? usedContentIds(safeHtml) : new Set<string>();
    return new Set((msg.attachments ?? []).filter((a) => a.contentId && used.has(a.contentId) && !failedInline.has(a.id)).map((a) => a.id));
  }, [failedInline, msg.attachments, safeHtml]);
  return (
    <div
      data-testid="fe2-mail-thread-message"
      style={{ borderTop: "1px solid var(--dub-color-border-default)", padding: "16px 24px" }}
    >
      <div
        onClick={() => setOpen((v) => !v)}
        style={{ display: "flex", alignItems: "center", gap: 12, cursor: "pointer" }}
      >
        <SenderAvatar p={msg.from} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
            <strong style={{ fontSize: "var(--dub-font-size-sm)", whiteSpace: "nowrap", flexShrink: 0 }}>{displayName(msg.from)}</strong>
            {open ? (
              <span
                style={{
                  fontSize: "var(--dub-font-size-xs)",
                  color: "var(--dub-color-text-muted)",
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                &lt;{msg.from.email}&gt;
              </span>
            ) : null}
          </div>
          {open ? (
            <button
              type="button"
              data-testid="fe2-mail-details-toggle"
              aria-haspopup="dialog"
              aria-label={`宛先: ${recipientSummary(msg, own)}（詳細を表示）`}
              onClick={(e) => {
                e.stopPropagation();
                setDetails(true);
              }}
              style={{
                all: "unset",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 2,
                maxWidth: "100%",
                fontSize: "var(--dub-font-size-xs)",
                color: "var(--dub-color-text-muted)",
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                宛先: {recipientSummary(msg, own)}
              </span>
              <MailIcon name="chevron-down" size={14} style={{ flexShrink: 0 }} />
            </button>
          ) : (
            <div
              style={{
                fontSize: "var(--dub-font-size-sm)",
                color: "var(--dub-color-text-muted)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {snippet(msg.body, 120)}
            </div>
          )}
        </div>
        <span style={{ fontSize: "var(--dub-font-size-xs)", color: "var(--dub-color-text-muted)", flexShrink: 0 }}>
          {fullDate(msg.date)}
        </span>
      </div>
      {open && msg.html && safeHtml ? (
        <HtmlMailBody
          safeHtml={safeHtml}
          html={msg.html}
          messageId={msg.id}
          attachments={msg.attachments ?? []}
          source={msg.outbound ? "sent" : "messages"}
          onInlineFailed={(id) => setFailedInline((prev) => new Set(prev).add(id))}
        />
      ) : open ? (
        <LinkifiedText
          testId="fe2-mail-body-text"
          text={msg.body}
          style={{
            marginTop: 16,
            marginLeft: 48,
            fontSize: "var(--dub-font-size-sm)",
            lineHeight: 1.6,
            color: "var(--dub-color-text-primary)",
          }}
        />
      ) : null}
      {open ? <Attachments msg={msg} inBody={inBody} /> : null}
      {details ? <MessageDetailsDialog msg={msg} subject={subject} own={own} onClose={() => setDetails(false)} /> : null}
    </div>
  );
}

function HeaderButton({ label, icon, onClick, testId }: { label: string; icon: Parameters<typeof MailIcon>[0]["name"]; onClick: () => void; testId?: string }): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...(testId ? { "data-testid": testId } : {})}
      onClick={onClick}
      style={{ all: "unset", cursor: "pointer", padding: 6, borderRadius: "var(--dub-radius-full)", color: "var(--dub-color-text-secondary)" }}
    >
      <MailIcon name={icon} size={20} />
    </button>
  );
}

export function ReadingPane({ thread, labels }: { thread: MailThreadModel; labels: Label[] }): JSX.Element {
  const { dispatch, state } = useMailStore();
  const mailApi = useMailApi();
  const setRead = useReadState();
  const canCompose = useCanCompose();
  // #942: another member's mailbox is read-only — no archive / delete / read / star / block controls.
  const viewingOther = useMailViewing() !== null;
  const [reply, setReply] = useState("");
  const [replyCc, setReplyCc] = useState("");
  const [replyBcc, setReplyBcc] = useState("");
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [replyFocused, setReplyFocused] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef<string | null>(null);
  // Inline-reply attachments: same shared hook/tray/preview as the floating compose.
  const att = useComposeAttachments();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const candidates = useMemo(() => addressCandidates(state.threads, state.me.email), [state.threads, state.me.email]);
  // Grow the inline reply with its content (capped; scrolls beyond) so a long reply is
  // readable to the end instead of being squeezed into a fixed 4-row box.
  useLayoutEffect(() => {
    const el = replyRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, [reply]);
  const lastIdx = thread.messages.length - 1;
  const own = ownAddresses(thread, state.me);
  const nudge = replyNudge(thread, new Date(), pendingReplyIds(state.scheduled));
  const chips = thread.labels.map((id) => labels.find((l) => l.id === id)).filter((l): l is Label => Boolean(l));

  // Gmail addressing (replyPlan): answer the last message — its sender (Reply-To if set) when
  // it was received, its original recipients when WE sent it (incl. a looped-back copy of our
  // own send). Previously the target was "the last row not flagged outbound", so the received
  // copy of our own reply (or another account's Sent row seen via oversight) was answered as
  // if someone else had written it, addressing the reply back to ourselves / the wrong party.
  const plan = replyPlan(thread.messages, own);
  const replyTo = plan.target;
  const replyRecipients = plan.reply;
  const all = plan.all;
  const parentId = plan.parentId;

  const openCompose = (mode: "reply" | "replyAll" | "forward"): void => {
    const to = mode === "forward" ? [] : mode === "replyAll" ? all.to : replyRecipients;
    const cc = mode === "replyAll" ? all.cc : [];
    // A forward carries the original's files with it; a reply never does (Gmail).
    const files = (replyTo.attachments ?? []).filter((a) => a.status === undefined || a.status === "stored");
    dispatch({
      type: "OPEN_COMPOSE",
      compose: {
        mode,
        to: addressLine(to),
        cc: addressLine(cc),
        subject: `${mode === "forward" ? "Fwd" : "Re"}: ${thread.subject.replace(/^(Re|Fwd):\s*/i, "")}`,
        body: mode === "forward" ? forwardBody(replyTo, thread.subject) : quote(replyTo),
        showCc: cc.length > 0,
        // Reply/replyAll thread against the correspondent's Message-Id; a forward is new.
        ...(mode !== "forward" && parentId ? { inReplyTo: parentId } : {}),
        ...(mode === "forward" && files.length > 0
          ? { seed: { source: replyTo.outbound ? ("sent" as const) : ("messages" as const), messageId: replyTo.id, attachments: files } }
          : {}),
      },
    });
  };

  // r / a / f live here because the reading pane owns the addressing.
  const openComposeRef = useRef(openCompose);
  openComposeRef.current = openCompose;
  const composingRef = useRef(false);
  composingRef.current = composing(state);
  const fullRef = useRef(false);
  fullRef.current = thread.full === true;
  useEffect(() => {
    if (!canCompose) return;
    const onKey = (e: KeyboardEvent): void => {
      if (shortcutsBlocked(e) || composingRef.current) return;
      if (e.key === "r") openComposeRef.current("reply");
      else if (e.key === "a") openComposeRef.current("replyAll");
      // A forward needs the full body and the files, which the list row doesn't carry.
      else if (e.key === "f" && fullRef.current) openComposeRef.current("forward");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canCompose]);

  const replySubject = /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`;
  const [inlineDraftId, setInlineDraftId] = useState(() => uid("reply"));
  const server = useServerDraft({
    id: inlineDraftId,
    draft: {
      mode: "reply",
      to: addressLine(replyRecipients),
      cc: replyCc,
      bcc: replyBcc,
      subject: replySubject,
      body: reply,
      ...(parentId ? { inReplyTo: parentId } : {}),
    },
    active: reply.trim() !== "" || replyCc.trim() !== "" || replyBcc.trim() !== "" || att.items.length > 0,
    att,
  });
  // Leaving the conversation keeps what was typed, as a draft of this reply.
  const flushRef = useRef(server.flush);
  flushRef.current = server.flush;
  useEffect(() => () => void flushRef.current(), []);

  const resetInline = (): void => {
    setReply("");
    setReplyCc("");
    setReplyBcc("");
    setShowCcBcc(false);
    setReplyFocused(false);
    att.clear();
    setInlineDraftId(uid("reply"));
  };

  /** What a floating compose reopens with if this reply can't be delivered. */
  const inlineCompose = (cc: MailPerson[], bcc: MailPerson[], body: string): ComposeState => ({
    id: inlineDraftId,
    mode: "reply",
    to: addressLine(replyRecipients),
    cc: addressLine(cc),
    bcc: addressLine(bcc),
    subject: replySubject,
    body,
    showCc: cc.length > 0,
    showBcc: bcc.length > 0,
    minimized: false,
    maximized: false,
    persisted: server.isSaved(),
    restored: true,
    seedInputs: att.items.flatMap((it) => (it.input ? [{ input: it.input, ...(it.remoteId ? { remoteId: it.remoteId } : {}) }] : [])),
    ...(parentId ? { inReplyTo: parentId } : {}),
  });

  const sendInline = (): void => {
    const body = reply.trim();
    const inputs = att.readyInputs();
    // A reply may be files alone, but not nothing at all.
    if ((body.length === 0 && inputs.length === 0) || replyRecipients.length === 0) return;
    if (att.hasPending) return;
    // Double click / click + shortcut can fire twice before the cleared box re-renders.
    const fingerprint = `${inlineDraftId}:${body}`;
    if (inFlight.current === fingerprint) return;
    inFlight.current = fingerprint;
    // Optimistic: append to the open thread immediately. deliver() POSTs it (with In-Reply-To
    // via the parent Message-Id) and re-syncs; a failure takes the reply back out of the
    // thread, reopens it as a floating compose and shows 送信できませんでした + 再試行.
    const cc = parseRecipients(replyCc).recipients;
    const bcc = parseRecipients(replyBcc).recipients;
    const messageId = uid("msg");
    dispatch({ type: "ADD_MESSAGE", threadId: thread.id, messageId, body, to: replyRecipients, cc, bcc, subject: thread.subject });
    const draftSettled = server.stop();
    const compose = inlineCompose(cc, bcc, body);
    resetInline();
    const req: mail.SendMailRequest = {
      to: replyRecipients,
      subject: replySubject,
      textBody: body,
    };
    if (cc.length > 0) req.cc = cc;
    if (bcc.length > 0) req.bcc = bcc;
    if (parentId) req.inReplyTo = parentId;
    if (inputs.length > 0) req.attachments = inputs;
    void deliver(mailApi, dispatch, {
      kind: "send",
      req,
      compose,
      appended: { threadId: thread.id, messageId },
      idempotencyKey: newIdempotencyKey(),
      draftSettled,
    }).finally(() => {
      if (inFlight.current === fingerprint) inFlight.current = null;
    });
  };

  // 予約送信 for the inline reply: same picker as the compose window. The reply keeps its
  // thread (inReplyTo), Cc/Bcc and attachments; it is NOT appended to the thread now — it
  // shows in 予約済み (and below, as a pending chip) and folds into the thread once delivered.
  // A failed schedule reopens the reply as a floating compose (deliver()), never lost.
  const scheduleInline = (when: Date): string | null => {
    const body = reply.trim();
    if (body.length === 0 && att.items.length === 0) return "本文を入力してください";
    if (replyRecipients.length === 0) return "宛先がありません";
    if (att.hasPending) return "添付ファイルを処理中です…";
    const cc = parseRecipients(replyCc).recipients;
    const bcc = parseRecipients(replyBcc).recipients;
    const req: mail.ScheduleMailRequest = { to: replyRecipients, subject: replySubject, textBody: body, scheduledAt: when.toISOString() };
    if (cc.length > 0) req.cc = cc;
    if (bcc.length > 0) req.bcc = bcc;
    if (parentId) req.inReplyTo = parentId;
    const inputs = att.readyInputs();
    if (inputs.length > 0) req.attachments = inputs;
    const draftSettled = server.stop();
    const compose = inlineCompose(cc, bcc, body);
    resetInline();
    void deliver(mailApi, dispatch, { kind: "schedule", req, compose, draftSettled });
    return null;
  };
  // Scheduled replies still waiting to go out for THIS thread (any message in it).
  // Compared with and without the domain: a reply to our own Sent row carries `<log id>@domain`.
  const bareRef = (id: string): string => id.trim().replace(/^<|>$/g, "");
  const threadMessageIds = new Set(thread.messages.flatMap((m) => (m.messageId ? [bareRef(m.messageId), bareRef(m.messageId).split("@")[0]!] : [])).filter(Boolean));
  const repliesHere = (ref: string | null | undefined): boolean =>
    Boolean(ref) && (threadMessageIds.has(bareRef(ref!)) || threadMessageIds.has(bareRef(ref!).split("@")[0]!));
  const scheduledHere = state.scheduled.filter((s) => s.status === "scheduled" && repliesHere(s.inReplyTo));
  const draftsHere = state.drafts.filter((d) => d.id !== inlineDraftId && repliesHere(d.inReplyTo));

  return (
    <section
      data-testid="fe2-mail-thread"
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
      <div style={{ display: "flex", alignItems: "center", gap: 8, height: 44, padding: "0 12px", borderBottom: "1px solid var(--dub-color-border-default)" }}>
        <HeaderButton label="一覧に戻る" icon="reply" onClick={() => dispatch({ type: "CLOSE_THREAD" })} testId="fe2-mail-thread-back" />
        <div style={{ width: 1, height: 20, background: "var(--dub-color-border-default)" }} />
        {viewingOther ? null : state.folder === "trash" ? (
          <>
            <HeaderButton label="受信トレイに戻す" icon="inbox" onClick={() => dispatch({ type: "RESTORE", ids: [thread.id] })} testId="fe2-mail-restore" />
            <HeaderButton
              label="完全に削除"
              icon="delete-forever"
              onClick={() => confirmPurge(1) && dispatch({ type: "PURGE", ids: [thread.id] })}
              testId="fe2-mail-purge"
            />
          </>
        ) : (
          <>
            {thread.folder === "archive" ? (
              <HeaderButton
                label="受信トレイに移動"
                icon="inbox"
                onClick={() => dispatch({ type: "RESTORE", ids: [thread.id], label: "受信トレイに移動しました" })}
                testId="fe2-mail-move-inbox"
              />
            ) : (
              <HeaderButton label="アーカイブ" icon="archive" onClick={() => dispatch({ type: "ARCHIVE", ids: [thread.id] })} />
            )}
            <HeaderButton label="削除" icon="trash" onClick={() => dispatch({ type: "TRASH", ids: [thread.id] })} />
          </>
        )}
        {!viewingOther && threadMine(thread) ? (
          <HeaderButton
            label={threadUnread(thread) ? "既読にする" : "未読にする"}
            icon="mail-open"
            onClick={() => setRead([thread.id], threadUnread(thread))}
          />
        ) : null}
        <span style={{ flex: 1 }} />
        {viewingOther ? null : <BlockSenderMenu thread={thread} />}
      </div>

      <div style={{ flex: 1, overflowY: "auto" }}>
        <div style={{ padding: "20px 24px 4px", display: "flex", alignItems: "center", gap: 12 }}>
          <h1 style={{ margin: 0, fontSize: "var(--dub-font-size-xl)", fontWeight: 500, color: "var(--dub-color-text-primary)", flex: 1 }}>
            {thread.subject || "(件名なし)"}
          </h1>
          {threadMine(thread) ? null : (
            <span title="ロール共有・監督権限で閲覧しているメールです" style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
              <Badge tone="info" testId="fe2-mail-shared-chip-pane">{sharedRecipientLabel(thread)}</Badge>
            </span>
          )}
          {viewingOther ? null : (
            <button
              type="button"
              aria-label={thread.starred ? "スターを外す" : "スターを付ける"}
              onClick={() => dispatch({ type: "TOGGLE_STAR", id: thread.id })}
              style={{ all: "unset", cursor: "pointer", padding: 4 }}
            >
              <MailIcon name={thread.starred ? "star-filled" : "star"} size={20} style={{ color: thread.starred ? "#f4b400" : "var(--dub-color-text-muted)" }} />
            </button>
          )}
        </div>
        {chips.length > 0 ? (
          <div style={{ padding: "0 24px 8px", display: "flex", gap: 6 }}>
            {chips.map((l) => (
              <span
                key={l.id}
                style={{ fontSize: 11, padding: "1px 8px", borderRadius: "var(--dub-radius-full)", border: `1px solid ${l.color}`, color: "var(--dub-color-text-secondary)" }}
              >
                {l.name}
              </span>
            ))}
          </div>
        ) : null}

        {/* スポンサー: 相手がどの営業先として数えられるか / 紐付け (sponsor:write のある人だけ)。 */}
        <SponsorMailLink addresses={thread.messages.flatMap((m) => [m.from.email, ...m.to.map((p) => p.email), ...(m.cc ?? []).map((p) => p.email)])} threadId={thread.id} />

        <BlockedBanner thread={thread} />

        {nudge && !viewingOther ? (
          <div className={styles.banner} data-reply-nudge="fe2-mail-reply-nudge" data-testid="fe2-mail-reply-nudge-banner">
            <span className={styles.text}>{nudge.days}日前に受信したメールにまだ返信していません</span>
            <span className={styles.actions}>
              {canCompose ? (
                <Button variant="secondary" size="sm" onClick={() => openCompose("reply")} testId="fe2-mail-reply-nudge-reply">
                  返信
                </Button>
              ) : null}
              {/* Literal marker survives minification so verify:live can grep the bundle. */}
              <span data-reply-nudge-dismiss="fe2-mail-reply-nudge-dismiss" style={{ display: "contents" }}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => dispatch({ type: "DISMISS_NUDGE", ids: [thread.id] })}
                  testId="fe2-mail-reply-nudge-dismiss"
                >
                  返信不要
                </Button>
              </span>
            </span>
          </div>
        ) : null}

        {thread.messages.map((m, i) => (
          <MessageBlock key={m.id} msg={m} defaultOpen={i === lastIdx} subject={thread.subject} own={own} />
        ))}

        {canCompose ? (
        <div style={{ borderTop: "1px solid var(--dub-color-border-default)", padding: "16px 24px", display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" data-testid="fe2-mail-reply" onClick={() => openCompose("reply")} style={actionBtn}>
            <MailIcon name="reply" size={16} /> 返信
          </button>
          <button type="button" data-testid="fe2-mail-reply-all" onClick={() => openCompose("replyAll")} style={actionBtn}>
            <MailIcon name="reply-all" size={16} /> 全員に返信
          </button>
          <button
            type="button"
            data-testid="fe2-mail-forward"
            disabled={!thread.full}
            title={thread.full ? undefined : "読み込み中…"}
            onClick={() => openCompose("forward")}
            style={{ ...actionBtn, ...(thread.full ? {} : { cursor: "default", opacity: 0.5 }) }}
          >
            <MailIcon name="forward" size={16} /> 転送
          </button>
        </div>
        ) : null}

        {scheduledHere.length > 0 ? (
          <ul className={inlineStyles.scheduledList} data-testid="fe2-mail-thread-scheduled">
            {scheduledHere.map((s) => (
              <li key={s.id} className={inlineStyles.scheduledItem} data-testid="fe2-mail-thread-scheduled-item">
                <MailIcon name="clock" size={14} />
                <span>{fullDate(s.scheduledAt)} に返信を送信予定</span>
                {s.attachments && s.attachments.length > 0 ? (
                  <span className={inlineStyles.scheduledAttach}>
                    <MailIcon name="paperclip" size={12} /> {s.attachments.length}
                  </span>
                ) : null}
                <button type="button" className={inlineStyles.linkBtn} onClick={() => dispatch({ type: "SET_FOLDER", folder: "scheduled" })}>
                  予約済みを開く
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {draftsHere.length > 0 ? (
          <ul className={inlineStyles.scheduledList} data-testid="fe2-mail-thread-drafts">
            {draftsHere.map((d) => (
              <li key={d.id} className={inlineStyles.scheduledItem}>
                <MailIcon name="draft" size={14} />
                <span>下書き: {snippet(d.body, 40) || "(本文なし)"}</span>
                <button type="button" className={inlineStyles.linkBtn} data-testid="fe2-mail-thread-draft-open" onClick={() => openDraft(state, dispatch, d)}>
                  続きを書く
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {canCompose ? (
        <div style={{ padding: "0 24px 24px" }}>
          <div style={{ display: "flex", gap: 12, border: "1px solid var(--dub-color-border-strong)", borderRadius: "var(--dub-radius-lg)", padding: 12 }}>
            <SenderAvatar p={state.me} size={32} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--dub-space-2, 8px)", marginBottom: "var(--dub-space-2, 8px)", fontSize: "var(--dub-font-size-xs)", color: "var(--dub-color-text-muted)" }}>
                <span data-testid="fe2-mail-inline-to" style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  宛先:{" "}
                  {replyRecipients.map((p, i) => (
                    <span key={p.email}>
                      {i > 0 ? ", " : null}
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--dub-space-1)", verticalAlign: "middle" }}>
                        {recipientIcon(p)}
                        {displayName(p)}
                      </span>
                    </span>
                  ))}
                </span>
                {!showCcBcc ? (
                  <button type="button" data-testid="fe2-mail-inline-ccbcc-toggle" onClick={() => setShowCcBcc(true)} style={ccBccBtn}>
                    Cc/Bcc
                  </button>
                ) : null}
              </div>
              {showCcBcc ? (
                <div style={{ marginBottom: "var(--dub-space-2, 8px)" }}>
                  <EmailAddressSelect variant="flush" label="Cc" value={replyCc} onChange={setReplyCc} parse={parseRecipients} candidates={candidates} removeIcon={<MailIcon name="x" size={12} />} renderTokenIcon={recipientIcon} testId="fe2-mail-inline-cc" />
                  <EmailAddressSelect variant="flush" label="Bcc" value={replyBcc} onChange={setReplyBcc} parse={parseRecipients} candidates={candidates} removeIcon={<MailIcon name="x" size={12} />} renderTokenIcon={recipientIcon} testId="fe2-mail-inline-bcc" />
                </div>
              ) : null}
              <textarea
                ref={replyRef}
                data-testid="fe2-mail-inline-reply"
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                onFocus={() => setReplyFocused(true)}
                placeholder={`${displayName(replyRecipients[0] ?? state.me)} に返信…`}
                rows={reply ? 4 : 1}
                style={{
                  width: "100%",
                  resize: "none",
                  minHeight: reply ? 96 : undefined,
                  maxHeight: "60vh",
                  overflowY: "auto",
                  lineHeight: 1.6,
                  whiteSpace: "pre-wrap",
                  boxSizing: "border-box",
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  color: "var(--dub-color-text-primary)",
                  fontSize: "var(--dub-font-size-md)",
                  fontFamily: "inherit",
                }}
              />
              {att.errors.length > 0 || att.items.length > 0 ? (
                <div className={inlineStyles.attachments}>
                  <AttachmentErrors errors={att.errors} onDismiss={att.dismissErrors} />
                  <AttachmentTray items={att.items} onRemove={att.remove} onOpen={setPreviewId} testId="fe2-mail-inline-attach-tray" />
                </div>
              ) : null}
              <AttachmentPreview items={att.items} openId={previewId} onClose={() => setPreviewId(null)} />
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                data-testid="fe2-mail-inline-attach-input"
                onChange={(e) => {
                  att.addFiles(e.target.files);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
              />
              {reply || replyFocused || att.items.length > 0 ? (
                <div className={inlineStyles.actions}>
                  <button
                    type="button"
                    data-testid="fe2-mail-inline-send"
                    onClick={sendInline}
                    disabled={att.hasPending}
                    style={{
                      all: "unset",
                      cursor: att.hasPending ? "not-allowed" : "pointer",
                      opacity: att.hasPending ? 0.6 : 1,
                      padding: "8px 20px",
                      borderRadius: "var(--dub-radius-full)",
                      background: "var(--dub-color-brand-500)",
                      color: "#fff",
                      fontWeight: 600,
                      fontSize: "var(--dub-font-size-sm)",
                    }}
                  >
                    送信
                  </button>
                  <SchedulePicker
                    testIdPrefix="fe2-mail-inline-schedule"
                    onSchedule={scheduleInline}
                    disabled={att.hasPending}
                    disabledReason="添付ファイルを処理中です…"
                    {...(att.items.length > 0 ? { hint: `添付ファイル ${att.items.length} 件も一緒に予約されます` } : {})}
                  />
                  {/* A reply keeps its 「Re:」 subject: only the template body goes in. */}
                  <TemplatePicker compose={{ subject: "", body: reply }} onInsert={(next) => setReply(next.body)} />
                  <button
                    type="button"
                    aria-label="ファイルを添付"
                    data-testid="fe2-mail-inline-attach"
                    className={inlineStyles.iconBtn}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <MailIcon name="paperclip" size={18} />
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        ) : null}
      </div>
    </section>
  );
}

const actionBtn: CSSProperties = {
  all: "unset",
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "6px 16px",
  borderRadius: "var(--dub-radius-full)",
  border: "1px solid var(--dub-color-border-strong)",
  color: "var(--dub-color-text-secondary)",
  fontSize: "var(--dub-font-size-sm)",
  fontWeight: 500,
};

const ccBccBtn: CSSProperties = {
  all: "unset",
  cursor: "pointer",
  flexShrink: 0,
  fontSize: "var(--dub-font-size-xs)",
  fontWeight: 600,
  color: "var(--dub-color-text-muted)",
};
