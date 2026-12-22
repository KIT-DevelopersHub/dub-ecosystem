// mail — mail-gateway namespace. 2-stage (theme15 decision5):
//   ① reference types (SendMail*, MailMessage, loop headers, inbound ctx): frozen.
//   ② Mailbox/Watch types: STUB pending 9-B.
// Mail policy (判断46/50): inbound = Cloudflare Email Routing -> Worker (self-built
// app); outbound = managed provider (SES暫定). Header stubs only in foundation.
import type { ISODateTime, CursorQuery } from "./common";

// ---- query contract (GET /messages, GET /sent — same shape) ----
export interface ListMailMessagesQuery extends CursorQuery {
  threadId?: string;
  // ADDITIVE (server-side search): free-text, case-insensitive (ASCII) substring match over
  // subject / snippet / body / From / To / Cc (Sent: subject / snippet / body / To / Cc).
  // Trimmed; blank = no search; max 200 chars. Narrows within the caller's account scope
  // only (never widens visibility). Combines with cursor/limit for paging the results.
  q?: string;
  // ADDITIVE (folder views): page by CONVERSATION for one mailbox view, with every filter
  // (blocked senders, the viewer's archive/trash/star/purge flags, mine/others) applied in
  // SQL BEFORE the limit, so each page holds exactly `limit` conversations (last page
  // excepted). The response then carries `total` (conversations in the view). Absent = the
  // legacy message-level list (no folder filtering), kept for older clients.
  folder?: MailFolderView;
  // ADDITIVE (folder views): false skips the view's `total` COUNT(*) (response omits it). Clients
  // that already hold GET /mail/counts (same per-view totals) use this on background re-syncs.
  withTotal?: boolean;
  // ADDITIVE (filters, #899): narrow the list on top of `q` / `folder`. All optional and ANDed.
  // GET /sent takes the same keys (a sent message is never unread: unread=1 returns nothing).
  /** "1" = only unread (conversation-level in a folder view), "0" = only read. */
  unread?: "1" | "0";
  /** Sender address, exact (case-insensitive). Sent: the From we sent as. */
  from?: string;
  /** Recipient address (To or Cc), exact (case-insensitive). */
  to?: string;
  /** "1" = only the viewer's starred conversations. */
  starred?: "1";
  /** "1" = only messages with a file attachment (inline images excluded). */
  hasAttachment?: "1";
  /** ISO8601: received (Sent: sent) at or after this instant. */
  after?: string;
  /** ISO8601: received (Sent: sent) strictly before this instant. */
  before?: string;
  /** Address the mail arrived at (a delivery's envelope / team list). Sent: the From. */
  mailbox?: string;
}

/** Parsed form of the #899 filter keys (what the gateway hands to the repo). */
export interface MailListFilters {
  unread?: boolean;
  from?: string;
  to?: string;
  starred?: true;
  hasAttachment?: true;
  after?: ISODateTime;
  before?: ISODateTime;
  mailbox?: string;
}

/** Server-side mailbox views for GET /mail/messages?folder=. `all` = every view except
 *  Trash and ブロック済み (the search scope). */
export type MailFolderView = "inbox" | "mine" | "others" | "starred" | "archive" | "trash" | "blocked" | "all";
export const MAIL_FOLDER_VIEWS: readonly MailFolderView[] = ["inbox", "mine", "others", "starred", "archive", "trash", "blocked", "all"];

/** GET /mail/messages?folder= response: a conversation page. `items` are the in-scope
 *  messages of the page's conversations; `total` counts conversations in the whole view. */
export interface MailMessagePage {
  items: MailMessageListItem[];
  nextCursor: string | null;
  total?: number;
}

/** GET /mail/counts: conversations per view, and how many have unread mail for the viewer
 *  (ブロック済み never counts as unread). */
export interface MailFolderCount {
  total: number;
  unread: number;
}
export type MailFolderCounts = Record<Exclude<MailFolderView, "all">, MailFolderCount>;

// ── Wire contract (query params) ─────────────────────────────────────────────
// SINGLE source of truth for the query-parameter *names* mail-gateway's messages list
// endpoint puts on the wire. The server (mail-gateway validation.ts parseListMessagesQuery)
// and the OpenAPI spec (docs/openapi/mail-gateway.yaml) are reconciled against this map in
// CI (see @dub/e2e-smoke wire-params.test.ts). The Sent-folder GET (/sent) uses the SAME
// parser, so its cursor/limit/threadId keys are covered by this same entry (it is not
// separately spec'd — documenting it is a noted follow-up). See
// docs/api-contracts/_wire-contract-enforcement.md.
export const MAIL_WIRE = {
  listMailMessages: { method: "GET", path: "/messages", query: ["after", "before", "cursor", "folder", "from", "hasAttachment", "limit", "mailbox", "q", "starred", "threadId", "to", "unread", "withTotal"] },
} as const;

// Compile-time tie: every query key the descriptor lists must be a real key of the typed
// query interface, so the descriptor and the type can never silently drift.
type _MailWireKeysAreTyped =
  (typeof MAIL_WIRE)[keyof typeof MAIL_WIRE]["query"][number] extends keyof ListMailMessagesQuery
    ? true
    : never;
const _mailWireKeyGuard: _MailWireKeysAreTyped = true;
void _mailWireKeyGuard;

// ---- ① frozen ----
export interface MailAddress {
  email: string;
  name?: string;
}
export interface SendMailRequest {
  to: MailAddress[];
  cc?: MailAddress[];
  // ADDITIVE (Bcc): envelope-only recipients. Delivered by the provider as real Bcc, never
  // written to any header; stored on the send log and shown in Sent to the sender only.
  // Same validation/limits as cc. Also persisted on a scheduled send (mail_scheduled.bcc_json).
  bcc?: MailAddress[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  inReplyTo?: string; // Message-Id being replied to
  loopHeaders?: MailLoopHeaders;
  // ADDITIVE (attachments slice; optional — omitting it is byte-identical to the frozen
  // shape). File bytes ride as base64 in the JSON body; the gateway persists them to R2
  // and hands the provider the structured attachment list. Bounded per-file / per-message
  // (see mail-gateway config). Frozen consumers that ignore it keep working unchanged.
  attachments?: MailAttachmentInput[];
  // ADDITIVE (共用アドレスから送る, 0027): the From the composer picked. Omitted = the server's
  // own choice (the sender's address, or the shared mailbox a reply goes out as). Only the
  // sender's own address or a shared mailbox they may send as is accepted (else 403).
  fromAddress?: string;
}
/** One outbound attachment on a SendMailRequest: filename + MIME + base64-encoded bytes. */
export interface MailAttachmentInput {
  filename: string;
  contentType: string;
  contentBase64: string; // base64 (standard alphabet) of the raw file bytes
}
/** Stored attachment METADATA (bytes live in R2). Returned on message/sent detail so the
 *  UI can list attachments and link each to its gateway download route. */
export interface MailAttachment {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  // ADDITIVE (改善#2 大容量対策): persistence status. Omitted/"stored" = bytes are in R2 and
  // downloadable (the frozen behaviour). A "dropped_*" status marks an attachment the gateway
  // could NOT store — too large for the per-file/total ceiling, or the inbound MIME was
  // truncated before its bytes arrived — so the UI surfaces it (disabled chip + reason)
  // instead of the file silently vanishing. sizeBytes carries the DECLARED size when known
  // (0 when unknown, e.g. a truncated tail). Download routes reject a non-"stored" id.
  status?: "stored" | "dropped_too_large" | "dropped_truncated";
  // ADDITIVE: Content-ID of an inbound part (no angle brackets), so an HTML body's
  // <img src="cid:..."> resolves to this attachment.
  contentId?: string;
}
export interface SendMailResponse {
  messageId: string;
  provider: "ses" | "mailchannels" | "resend"; // managed outbound (SES暫定)
  acceptedAt: ISODateTime;
}
export interface MailMessage {
  id: string;
  messageId: string; // RFC Message-Id
  threadId: string;
  from: MailAddress;
  to: MailAddress[];
  subject: string;
  snippet: string;
  receivedAt: ISODateTime;
}
// Loop-prevention headers stamped on outbound + checked on inbound.
export interface MailLoopHeaders {
  "x-dub-mail-loop"?: string;
  "auto-submitted"?: string;
}
// Context passed to the inbound Email Routing Worker handler.
export interface InboundMailContext {
  from: string;
  to: string;
  messageId: string;
  rawSize: number;
  receivedAt: ISODateTime;
}

// ---- ③ inbox read-state + body (統合波 next slice; ADDITIVE — frozen ① untouched) ----
// The frozen `MailMessage` carries no read flag and no body (snippet only). Rather
// than mutate it, the inbox-detail slice layers read-state / body on as SUPERSETS:
// every type below `extends MailMessage`, so anything typed `MailMessage` still
// accepts them and existing consumers keep working. Populated from mail_inbound's
// added columns (read_at / body_text / html_body).

/** Per-message read state. read = (mail_inbound.read_at IS NOT NULL). */
export interface MailMessageState {
  read: boolean;
}
/** List/row view: the frozen message plus its read flag (drives the unread badge). */
export interface MailMessageListItem extends MailMessage, MailMessageState {
  // ADDITIVE: true when the message is delivered to the caller's own account; false when it
  // is visible only through oversight (mail:read_all) or role sharing (mail:read_role_shared).
  // Absent from older gateways — treat absent as true.
  mine?: boolean;
  // ADDITIVE: Cc recipients of a received message (mail_inbound.cc_json, 0012). Omitted when
  // the message had none or was stored before 0012.
  cc?: MailAddress[];
  // ADDITIVE: true when the sender matches the VIEWER's own block list (mail_sender_blocks,
  // 0021). Derived per request, never stored on the message, so unblocking restores it.
  // Clients keep blocked mail out of the inbox / unread counts (ブロック済み view only).
  // Absent from older gateways — treat absent as false.
  blocked?: boolean;
}
/** Detail view: list item plus the full body. Inbound persists text; htmlBody is
 *  optional (present only when a message carried an HTML part) and MUST be sanitized
 *  before rendering. */
/** Delivery details of a received message, read from its headers at ingest (Gmail's
 *  "show details" dialog). Every field is best-effort: absent = the header was missing
 *  or the row was stored before 0013. */
export interface MailHeaderMeta {
  replyTo?: MailAddress[]; // Reply-To header
  deliveredTo?: string; // envelope recipient = the address this copy reached (the owner's own)
  mailedBy?: string; // envelope sender (MAIL FROM) domain
  signedBy?: string; // DKIM signing domain that passed (Cloudflare's ARC-Authentication-Results)
  tls?: boolean; // whether the hop into Cloudflare used TLS; absent = unknown
}
export interface MailMessageDetail extends MailMessageListItem {
  textBody: string;
  htmlBody?: string;
  // ADDITIVE (0013): delivery details for the "show details" dialog. Omitted when unknown.
  headerMeta?: MailHeaderMeta;
  // ADDITIVE (attachments slice): attachment metadata for this message. Omitted/[] when
  // the message carried none; each entry links to GET …/messages/:id/attachments/:attId.
  attachments?: MailAttachment[];
}
/** A thread = its id plus every message in receipt order (each a full detail). */
export interface MailThread {
  id: string;
  messages: MailMessageDetail[];
}

// ---- ④ Sent folder (統合波 next slice; ADDITIVE — frozen ① untouched) ----
// The idempotent send-log (二重送信ゼロ) is the source of truth for outbound mail.
// These read DTOs project a status='sent' send-log row into a Gmail-style "Sent"
// list/detail so the UI can show what was sent. Populated from mail_send_log's added
// columns (text_body / html_body / cc_json / snippet / from_address; migration 0004).

/** Sent-folder list row: one delivered outbound message (send-log status='sent'). */
export interface MailSentListItem {
  id: string;
  from?: MailAddress; // envelope From used for the send (when recorded)
  to: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[]; // ADDITIVE: present only for the sender's own view (never read_all)
  subject: string;
  snippet: string;
  sentAt: ISODateTime;
  provider: SendMailResponse["provider"];
  providerMessageId?: string;
  status: "sent";
  threadId?: string; // set for a reply (= parent message id); lets a client thread the reply into its conversation
  // ADDITIVE: false when this row is another account's send, visible only via oversight
  // (mail:read_all). Absent/true = the viewer sent it. Lets a client keep someone else's
  // From out of "my addresses" (自分 labelling, reply-all exclusion, reply addressing).
  mine?: boolean;
  // ADDITIVE (Sent → conversation, Gmail parity): the conversation this send belongs to,
  // present only when it holds other messages the viewer can see (a reply received, or a
  // further send of ours). Absent = a lone send.
  conversation?: MailSentConversation;
}
/** The conversation a sent row belongs to (Gmail's Sent list opens the whole thread). */
export interface MailSentConversation {
  /** Thread id: the key of GET /threads/:id and the received rows' `threadId`. */
  id: string;
  /** Messages the viewer can see in it: received (in their scope) + their own sends. */
  messageCount: number;
  /** Newest message time in the conversation. */
  latestAt: ISODateTime;
  /** Distinct senders of the received messages, oldest first (newest replier last). */
  repliedBy: MailAddress[];
}
/** Sent-folder detail: the list row plus the full body. htmlBody optional (present
 *  only when the send carried an HTML part) and MUST be sanitized before rendering. */
export interface MailSentDetail extends MailSentListItem {
  textBody: string;
  htmlBody?: string;
  // ADDITIVE (attachments slice): attachment metadata for this sent message. Omitted/[]
  // when none; each entry links to GET …/sent/:id/attachments/:attId.
  attachments?: MailAttachment[];
}

// ---- ⑤ Scheduled send (予約送信 / 予約投稿; ADDITIVE — frozen ① untouched) ----
// A compose the sender parked to go out at a future time (Gmail's "送信日時を設定"). The
// full payload is stored in mail_scheduled with status='scheduled' and a due time; a
// free-tier drain claims due rows and hands each to the SAME send core as an immediate
// send (so 二重送信ゼロ / Sent-folder / archive-CC all hold). List / edit / cancel act on
// still-'scheduled' rows only. Attachments + Bcc ride along (ADDITIVE, migration 0020):
// the bytes are parked in R2 and re-attached by the drain at delivery time.

/** Terminal + live states of a scheduled send. */
export type ScheduledSendStatus = "scheduled" | "sent" | "canceled" | "failed";

/** POST /mail/scheduled body: a SendMailRequest plus the future send time. */
export interface ScheduleMailRequest extends SendMailRequest {
  /** ISO8601 time to send. Must be in the future (server rejects a past time). */
  scheduledAt: ISODateTime;
}
/** Accepted-schedule ack (POST /mail/scheduled). */
export interface ScheduleMailResponse {
  id: string;
  scheduledAt: ISODateTime;
  status: "scheduled";
}
/** Scheduled-folder list row (body omitted; snippet only, like the Sent list). */
export interface ScheduledSendListItem {
  id: string;
  from?: MailAddress; // resolved envelope From when already known (else at send time)
  to: MailAddress[];
  cc?: MailAddress[];
  subject: string;
  snippet: string;
  scheduledAt: ISODateTime;
  createdAt: ISODateTime;
  status: ScheduledSendStatus;
  inReplyTo?: string; // set when the scheduled send is a reply
  sentMessageId?: string; // set once delivered (status='sent')
  errorCode?: string; // set when the drain gave up (status='failed')
  // ADDITIVE (0020): metadata of the files parked with the schedule (bytes in R2). Absent
  // when none, so an attachment-less row is byte-identical to the 0010 shape.
  attachments?: MailAttachment[];
}
/** Scheduled-folder detail: list row plus the full editable body. */
export interface ScheduledSendDetail extends ScheduledSendListItem {
  textBody: string;
  htmlBody?: string;
  bcc?: MailAddress[]; // ADDITIVE (0020): envelope-only Bcc, shown to the owner only
}
/** PATCH /mail/scheduled/:id — edit fields and/or reschedule. All optional; only the
 *  provided fields change. Allowed only while the row is still 'scheduled'. */
export interface ScheduleMailPatch {
  to?: MailAddress[];
  cc?: MailAddress[];
  subject?: string;
  textBody?: string;
  htmlBody?: string;
  scheduledAt?: ISODateTime;
}

// ---- ⑥ per-user thread flags (改善#8; ADDITIVE — frozen ① untouched) ----
// Star / archive / trash persisted server-side, per user + per thread, so they survive a
// reload (previously in-memory only). A thread with no stored row is all-false (default).
/** One thread's flag state for the signed-in user. `purged` (完全に削除) is Gmail's
 *  "permanently delete from MY mailbox": a per-user, one-way view state (no restore) that
 *  hides the conversation from every folder for this viewer only — the row/body is NEVER
 *  physically deleted, so other accounts (and admins) still see it. */
export interface MailThreadFlags {
  threadId: string;
  starred: boolean;
  archived: boolean;
  trashed: boolean;
  purged: boolean;
  /** 返信不要: when the user dismissed the reply nudge (ISO), null = not dismissed. Covers only
   *  mail received up to this moment — a newer received message brings the nudge back.
   *  ADDITIVE: an older gateway omits it (clients treat absent as null). */
  noReplyAt: ISODateTime | null;
}
/** Partial flag update (PATCH-style): only the provided flags change. */
export interface MailThreadFlagsPatch {
  starred?: boolean;
  archived?: boolean;
  trashed?: boolean;
  purged?: boolean;
  /** true = dismiss the reply nudge now (server stamps noReplyAt = now, every press);
   *  false = clear it (undo). Absent = leave noReplyAt unchanged. */
  noReply?: boolean;
}

// ---- read state (既読 / 未読, ADDITIVE) ----
/** POST /mail/read-state: set the viewer's OWN read state of these received messages. A
 *  message the viewer only sees through oversight or role sharing is left untouched. */
export interface MailReadStateRequest {
  ids: string[];
  read: boolean;
}
export const MAIL_READ_STATE_LIMIT = 500;
/** POST /mail/bulk: apply one action to every conversation of a view, the pages the client
 *  has not loaded included. Read state changes the viewer's own copies only (as read-state);
 *  archive / trash are the viewer's personal flags. */
export type MailBulkAction = "read" | "unread" | "archive" | "trash";
export const MAIL_BULK_ACTIONS: readonly MailBulkAction[] = ["read", "unread", "archive", "trash"];
export interface MailBulkRequest {
  folder: MailFolderView;
  action: MailBulkAction;
}

// ---- drafts (下書き, 0025) ----
// A compose in progress, personal to its owner. Addresses are the raw field text: a draft may
// hold a half-typed recipient that would not pass the send validation yet.
export type MailDraftMode = "new" | "reply" | "replyAll" | "forward";
export interface MailDraftInput {
  mode: MailDraftMode;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  inReplyTo?: string;
}
export interface MailDraft extends MailDraftInput {
  id: string;
  updatedAt: ISODateTime;
  attachments: MailAttachment[];
}
export const MAIL_DRAFT_LIMIT = 200;

// ---- templates (定型文, 0026, #867) ----
// Saved subject + body a member inserts into a compose. Personal to its owner. The id is
// client-minted (like a draft) so a save can be shown before the server answers.
export interface MailTemplateInput {
  title: string; // 1..MAIL_TEMPLATE_TITLE_MAX, shown in the picker
  subject: string; // may be empty (insert the body only)
  body: string;
}
export interface MailTemplate extends MailTemplateInput {
  id: string;
  updatedAt: ISODateTime;
}
export const MAIL_TEMPLATE_LIMIT = 100;
export const MAIL_TEMPLATE_TITLE_MAX = 100;
export const MAIL_TEMPLATE_BODY_MAX = 50_000;
/** GET /mail/templates */
export interface MailTemplateList {
  items: MailTemplate[];
}

// ---- new-mail notification (#869) ----
// mail-gateway POSTs one notification per owned delivery (notification-service /notify).
// The inbox item links back with resourceType MAIL_RECEIVED_RESOURCE_TYPE / resourceId =
// the inbound row id (MailMessage.id); the client opens it at /mail?open=<id>.
export const MAIL_RECEIVED_NOTIFY_TYPE = "mail.received";
export const MAIL_RECEIVED_RESOURCE_TYPE = "mail_message";
/** Query parameter of /mail that opens the conversation holding that message id. */
export const MAIL_OPEN_QUERY_PARAM = "open";

// ---- sender block list (この送信者をブロック, 0021) ----
// Personal (per mailbox owner) list of blocked sender addresses / whole domains. Blocking
// never deletes mail: blocked messages stay stored and are only flagged `blocked` on read.
export type MailSenderBlockKind = "address" | "domain";
/** One entry of the signed-in user's block list. `value` is lowercased: a full address for
 *  kind "address", a bare domain ("example.com") for kind "domain". */
export interface MailSenderBlock {
  value: string;
  kind: MailSenderBlockKind;
  createdAt: ISODateTime;
}
/** POST /mail/blocks body. `kind` defaults from the value ("@" present -> address). */
export interface MailSenderBlockRequest {
  value: string;
  kind?: MailSenderBlockKind;
}
/** Per-user cap on block-list entries (the API answers 409 beyond it). */
export const MAIL_SENDER_BLOCK_LIMIT = 500;

// ---- sender icons (Dub users only) ----
/** POST /mail/avatars body: the addresses to resolve (deduped, at most MAIL_AVATAR_LOOKUP_LIMIT). */
export interface MailAvatarsRequest {
  emails: string[];
}
/** lowercased email -> avatar URL, only for active Dub users that set an icon. Others are absent. */
export interface MailAvatarsResponse {
  avatars: Record<string, string>;
}
export const MAIL_AVATAR_LOOKUP_LIMIT = 50;

// ---- per-user opt-in auto-forward (Gmail 自動転送, 0023) ----
// Each account may opt in to have the mail delivered TO IT also forwarded to one personal
// address it owns (typically Gmail) as a backup. Ownership is proven by the verification
// link Cloudflare Email Routing mails to that address; nothing is forwarded before that.
/** none = not registered, pending = verification mail sent / not clicked yet, verified = ready. */
/** GET / PUT /mail/private-mailbox (T-914): 本人だけが読める受信箱. While enabled, the owner's
 *  mail is hidden from every other account (read_all oversight, role sharing, 班・チームの閲覧). */
export interface MailPrivateMailboxSetting {
  enabled: boolean;
  /** When it was turned on (null = off). */
  since: ISODateTime | null;
}

export type MailForwardStatus = "none" | "pending" | "verified";
/** GET /mail/forward (and every mutation's response). */
export interface MailForwardSetting {
  /** Lowercased personal address, or null when not registered. */
  target: string | null;
  status: MailForwardStatus;
  /** The user's switch. Takes effect only once `status` is "verified". */
  enabled: boolean;
  /** enabled AND verified AND the feature is available = new mail is being forwarded. */
  active: boolean;
  /** False when the server cannot run the feature (Email Routing not configured / switched off). */
  available: boolean;
  requestedAt: ISODateTime | null;
  verifiedAt: ISODateTime | null;
  /** Most recent forward attempt (null = none yet). Errors are short, address-free strings. */
  lastResult: "forwarded" | "failed" | null;
  lastError: string | null;
  lastAt: ISODateTime | null;
}
/** PUT /mail/forward body: register (or change / re-verify) the personal address. */
export interface MailForwardRegisterRequest {
  target: string;
}
/** PATCH /mail/forward body: turn forwarding on/off without re-verifying. */
export interface MailForwardPatch {
  enabled: boolean;
}

// ---- team mailing lists (チームのメーリングリスト, 0024) ----
// A list address delivers to every Dub account linked to the team's 運営メンバー. Membership
// is the team roster itself, so it is not part of this DTO.
export interface MailTeamList {
  id: string;
  /** Lowercased full address, e.g. design@developershub.jp. */
  address: string;
  localPart: string;
  teamId: string;
  createdAt: ISODateTime;
}
/** POST /mail/admin/lists body. The address is always `${localPart}@` our own zone. */
export interface MailTeamListCreateRequest {
  localPart: string;
  teamId: string;
}
// ---- shared sending addresses (共用アドレスから送る, 0027) ----
// A shared address (e.g. info@) that members pick as the From in compose. The external side
// sees the shared address with its display name; replies to such a send also reach the
// member who sent it. Who may pick it: every 運営メンバー, or one team's members.
export type MailSharedMailboxAllow = "all_members" | "team";
export interface MailSharedMailboxInput {
  displayName: string; // shown as the From name, e.g. 北陸ITカンファレンス 実行委員会
  signature: string; // put at the end of the body when picked in compose ("" = none)
  allow: MailSharedMailboxAllow;
  teamId?: string | null; // required when allow is "team"
}
export interface MailSharedMailbox extends MailSharedMailboxInput {
  id: string;
  /** Lowercased full address, e.g. info@developershub.jp. */
  address: string;
  teamId: string | null;
  updatedAt: ISODateTime;
}
/** POST /mail/admin/shared-mailboxes body. The address is always `${localPart}@` our own zone. */
export interface MailSharedMailboxCreateRequest extends MailSharedMailboxInput {
  localPart: string;
}
/** One From the signed-in user may send as (GET /mail/send-as). */
export interface MailSendAsOption {
  address: string;
  /** "self" = the user's own address (the default); "shared" = a shared mailbox (0027);
   *  "team_list" = the mailing list of a team the user belongs to (0024). Any kind but "self"
   *  Cc's the sender on every send (forced by the gateway; compose shows it fixed). */
  kind: "self" | "shared" | "team_list";
  displayName?: string;
  signature?: string;
}
/** GET /mail/send-as: the user's own address first, then the shared mailboxes they may use. */
export interface MailSendAsList {
  items: MailSendAsOption[];
}
/** Why a managed mailbox is visible: the viewer leads the member's 班 / organizes their team. */
export type MailManagedRelation = "squad" | "team";
/** One member whose mailbox the viewer may open read-only (GET /mail/managed-mailboxes, #942). */
export interface MailManagedMailbox {
  userId: string;
  name: string;
  relation: MailManagedRelation;
}
/** GET /mail/managed-mailboxes: empty unless the viewer holds mail:read_managed and leads a
 *  班 (役職 リーダー) or organizes a team (役職 オーガナイザー). */
export interface MailManagedMailboxList {
  items: MailManagedMailbox[];
}
export const MAIL_SHARED_DISPLAY_NAME_MAX = 100;
export const MAIL_SHARED_SIGNATURE_MAX = 2_000;

/** Registrations (= verification mails) one account may trigger per UTC day. */
export const MAIL_FORWARD_DAILY_REGISTER_LIMIT = 5;

// ---- ② STUB: 未決B(9-B)解決後に確定 ----
export interface Mailbox {
  address: string; // STUB
}
export interface MailWatch {
  id: string; // STUB
}
