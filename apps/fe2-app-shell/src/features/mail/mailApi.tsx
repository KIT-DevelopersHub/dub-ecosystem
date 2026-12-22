// Mail feature api adapter (design 2-4). Like FE3–FE7's client adapters, mail rides
// the ONE shell api-client (src/lib/api-client.tsx): session cookie, 401→refresh,
// requestId, error normalization. Callers never write fetch and never paste a token
// — the browser session authorizes every call. Send targets the user-facing
// /api/v1/mail/outbox (mail:send); the raw internal /mail/send stays 404 externally.
import type { common, mail } from "@dub/types";
import type { ApiClient } from "../../lib/api-client.tsx";

type SendMailRequest = mail.SendMailRequest;
type SendMailResponse = mail.SendMailResponse;
type MailMessageListItem = mail.MailMessageListItem;
type MailMessageDetail = mail.MailMessageDetail;
type MailMessageState = mail.MailMessageState;
type MailThread = mail.MailThread;
type MailSentListItem = mail.MailSentListItem;
type MailSentDetail = mail.MailSentDetail;
type ScheduleMailRequest = mail.ScheduleMailRequest;
type ScheduleMailResponse = mail.ScheduleMailResponse;
type ScheduleMailPatch = mail.ScheduleMailPatch;
type ScheduledSendListItem = mail.ScheduledSendListItem;
type ScheduledSendDetail = mail.ScheduledSendDetail;
type Paginated<T> = common.Paginated<T>;

/** Where a stored attachment lives (its download route's collection). */
export type AttachmentSource = "messages" | "sent" | "drafts";

export interface InboxQuery {
  limit?: number;
  cursor?: string;
  threadId?: string;
  /** Server-side free-text search (mail.ListMailMessagesQuery.q). */
  q?: string;
  /** Folder view: conversation-paged with blocked senders + flags filtered server-side. */
  folder?: mail.MailFolderView;
  /** false: skip the view's total COUNT (the caller takes it from counts()). */
  withTotal?: boolean;
  /** #899 list filters (unread / from / to / starred / attachment / dates / mailbox). */
  filters?: MailFilterQuery;
}

export interface SentQuery {
  limit?: number;
  cursor?: string;
  q?: string;
  filters?: MailFilterQuery;
}

/** The #899 filter keys of mail.ListMailMessagesQuery (shared by /messages and /sent). */
export type MailFilterQuery = Pick<mail.ListMailMessagesQuery, "unread" | "from" | "to" | "starred" | "hasAttachment" | "after" | "before" | "mailbox">;

function putFilters(q: Record<string, string | number | boolean | undefined>, f: MailFilterQuery | undefined): void {
  if (!f) return;
  for (const [k, v] of Object.entries(f)) if (v !== undefined) q[k] = v;
}

export interface ScheduledQuery {
  limit?: number;
  cursor?: string;
}

export interface MailApi {
  /** Compose + send via the gateway (session-authorized, mail:send). `idempotencyKey`
   *  (x-dub-idempotency-key) collapses a repeated submit of the same send into one mail. */
  send(req: SendMailRequest, opts?: { idempotencyKey?: string }): Promise<SendMailResponse>;
  /** List received messages with their read flag (mail:read). */
  listInbox(query?: InboxQuery): Promise<mail.MailMessagePage>;
  /** Conversations + unread per folder view (sidebar badges) (mail:read). */
  counts(): Promise<mail.MailFolderCounts>;
  /** Fetch one message's full detail — body + read state (mail:read). */
  getMessage(id: string): Promise<MailMessageDetail>;
  /** Fetch a whole thread (every message, bodies included) (mail:read). */
  getThread(threadId: string): Promise<MailThread>;
  /** Mark a message read (idempotent). Returns the resulting read state (mail:read). */
  markRead(id: string): Promise<MailMessageState>;
  /** Set the viewer's own read state on received messages (既読 / 未読; mail:read). */
  setReadState(ids: string[], read: boolean): Promise<void>;
  /** Apply one action to every conversation of a view, unloaded pages included (mail:read). */
  bulkAction(folder: mail.MailFolderView, action: mail.MailBulkAction): Promise<void>;
  /** The signed-in user's drafts, newest first (mail:read). */
  listDrafts(): Promise<mail.MailDraft[]>;
  /** Create or update one draft under its client-minted id (mail:send). */
  saveDraft(id: string, draft: mail.MailDraftInput): Promise<mail.MailDraft>;
  /** Discard a draft and its files. Idempotent (mail:send). */
  deleteDraft(id: string): Promise<void>;
  /** Attach one file to a saved draft (mail:send). */
  addDraftAttachment(id: string, input: mail.MailAttachmentInput): Promise<mail.MailAttachment>;
  /** Remove one file from a draft (mail:send). */
  removeDraftAttachment(id: string, attId: string): Promise<void>;
  /** 定型文 (#867): the signed-in user's templates, newest first (mail:read). */
  listTemplates(): Promise<mail.MailTemplate[]>;
  /** Create or replace a template under a client-minted id (mail:send). */
  saveTemplate(id: string, input: mail.MailTemplateInput): Promise<mail.MailTemplate>;
  /** Idempotent (mail:send). */
  deleteTemplate(id: string): Promise<void>;
  /** 共用アドレス (0027): the Froms the user may pick, own address first (mail:read). Optional so
   *  fakes without it simply offer no choice. */
  listSendAs?(): Promise<mail.MailSendAsOption[]>;
  /** #942: the members whose mailbox the signed-in user may open read-only (their 班 / team).
   *  Optional so fakes without it simply offer no picker. */
  listManagedMailboxes?(): Promise<mail.MailManagedMailbox[]>;
  /** #942: a read-only api over one managed member's mailbox (reads go to /mail/managed/:userId;
   *  every write rejects without a request). Optional like listManagedMailboxes. */
  forManaged?(userId: string): MailApi;
  /** List sent messages, newest first (mail:read). */
  listSent(query?: SentQuery): Promise<Paginated<MailSentListItem>>;
  /** Fetch one sent message's full detail — body + recipients (mail:read). */
  getSent(id: string): Promise<MailSentDetail>;
  /** Download one attachment's bytes as a Blob (session-authorized; mail:read). */
  downloadAttachment(kind: AttachmentSource, messageId: string, attId: string): Promise<Blob>;
  /** List the signed-in user's persisted thread flags (star/archive/trash) (mail:read). */
  listFlags(): Promise<mail.MailThreadFlags[]>;
  /** Persist a thread's flags (PATCH: only provided flags change). Returns the new state. */
  setFlags(threadId: string, patch: mail.MailThreadFlagsPatch): Promise<mail.MailThreadFlags>;
  /** Schedule a compose for a future time (予約送信; mail:send). */
  schedule(req: ScheduleMailRequest): Promise<ScheduleMailResponse>;
  /** List still-scheduled sends, soonest due first (mail:read). */
  listScheduled(query?: ScheduledQuery): Promise<Paginated<ScheduledSendListItem>>;
  /** Fetch one scheduled send's full detail — body + recipients (mail:read). */
  getScheduled(id: string): Promise<ScheduledSendDetail>;
  /** Edit / reschedule a still-scheduled send (mail:send). */
  updateScheduled(id: string, patch: ScheduleMailPatch): Promise<ScheduledSendDetail>;
  /** Cancel (取消) a still-scheduled send (mail:send). */
  cancelScheduled(id: string): Promise<{ id: string; status: "canceled" }>;
  /** The signed-in user's sender block list, newest first (mail:read). */
  listBlocks(): Promise<mail.MailSenderBlock[]>;
  /** Block a sender address or a whole domain (idempotent). Mail is never deleted. */
  addBlock(req: mail.MailSenderBlockRequest): Promise<mail.MailSenderBlock>;
  /** Unblock (address or domain value as listed). */
  removeBlock(value: string): Promise<{ value: string; blocked: false }>;
  /** Icons of the Dub users behind these addresses (≤ MAIL_AVATAR_LOOKUP_LIMIT). Others are absent. */
  avatars(emails: string[]): Promise<mail.MailAvatarsResponse>;
  /** The signed-in user's opt-in auto-forward setting (Gmail 自動転送). */
  getForward(): Promise<mail.MailForwardSetting>;
  /** Register / change the personal address; Cloudflare mails it a verification link. */
  registerForward(req: mail.MailForwardRegisterRequest): Promise<mail.MailForwardSetting>;
  /** Turn auto-forward on/off (takes effect once the address is verified). */
  updateForward(patch: mail.MailForwardPatch): Promise<mail.MailForwardSetting>;
  /** Stop and forget the personal address. */
  removeForward(): Promise<mail.MailForwardSetting>;
  /** 本人だけが読める受信箱 (T-914): the signed-in user's own switch. */
  getPrivateMailbox(): Promise<mail.MailPrivateMailboxSetting>;
  setPrivateMailbox(enabled: boolean): Promise<mail.MailPrivateMailboxSetting>;
}

const MAIL = "/api/v1/mail";
const IDEMPOTENCY_HEADER = "x-dub-idempotency-key";

/** Fresh idempotency key for one user send (reused by its retries). */
export function newIdempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function inboxQuery(query: InboxQuery | undefined): Record<string, string | number | boolean | undefined> {
  const q: Record<string, string | number | boolean | undefined> = {};
  if (query?.limit !== undefined) q.limit = query.limit;
  if (query?.cursor !== undefined) q.cursor = query.cursor;
  if (query?.threadId !== undefined) q.threadId = query.threadId;
  if (query?.q !== undefined) q.q = query.q;
  if (query?.folder !== undefined) q.folder = query.folder;
  if (query?.withTotal === false) q.withTotal = "0";
  return q;
}

function sentQuery(query: SentQuery | undefined): Record<string, string | number | boolean | undefined> {
  const q: Record<string, string | number | boolean | undefined> = {};
  if (query?.limit !== undefined) q.limit = query.limit;
  if (query?.cursor !== undefined) q.cursor = query.cursor;
  if (query?.q !== undefined) q.q = query.q;
  return q;
}

const withQuery = (q: Record<string, string | number | boolean | undefined>) => (Object.keys(q).length > 0 ? { query: q } : {});

/** Thrown by every write of a managed (read-only) mailbox — nothing is sent to the server. */
export class ReadOnlyMailboxError extends Error {
  constructor() {
    super("他のメンバーのメールは閲覧のみです");
    this.name = "ReadOnlyMailboxError";
  }
}

/** #942: one managed member's mailbox, read-only. Reads go to /mail/managed/:userId/*; the
 *  caller's personal lists (drafts, templates, scheduled, blocks, flags) are empty here, and
 *  every write rejects before any request, so nothing can be sent as / changed for the member. */
export function createManagedMailApi(api: ApiClient, userId: string): MailApi {
  const base = `${MAIL}/managed/${encodeURIComponent(userId)}` as const;
  const denied = (): Promise<never> => Promise.reject(new ReadOnlyMailboxError());
  return {
    listInbox: (query) => api.request<mail.MailMessagePage>({ method: "GET", path: `${base}/messages`, ...withQuery(inboxQuery(query)) }),
    counts: () => api.request<mail.MailFolderCounts>({ method: "GET", path: `${base}/counts` }),
    getMessage: (id) => api.request<MailMessageDetail>({ method: "GET", path: `${base}/messages/${encodeURIComponent(id)}` }),
    getThread: (threadId) => api.request<MailThread>({ method: "GET", path: `${base}/threads/${encodeURIComponent(threadId)}` }),
    listSent: (query) => api.request<Paginated<MailSentListItem>>({ method: "GET", path: `${base}/sent`, ...withQuery(sentQuery(query)) }),
    getSent: (id) => api.request<MailSentDetail>({ method: "GET", path: `${base}/sent/${encodeURIComponent(id)}` }),
    downloadAttachment: (kind, messageId, attId) =>
      kind === "drafts" ? denied() : api.download(`${base}/${kind}/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attId)}` as `/api/v1/${string}`),
    avatars: (emails) => api.request<mail.MailAvatarsResponse, mail.MailAvatarsRequest>({ method: "POST", path: `${MAIL}/avatars`, body: { emails } }),
    listDrafts: () => Promise.resolve([]),
    listTemplates: () => Promise.resolve([]),
    listFlags: () => Promise.resolve([]),
    listBlocks: () => Promise.resolve([]),
    listScheduled: () => Promise.resolve({ items: [], nextCursor: null }),
    listSendAs: () => Promise.resolve([]),
    listManagedMailboxes: () => Promise.resolve([]),
    send: denied,
    markRead: denied,
    setReadState: denied,
    bulkAction: denied,
    saveDraft: denied,
    deleteDraft: denied,
    addDraftAttachment: denied,
    removeDraftAttachment: denied,
    saveTemplate: denied,
    deleteTemplate: denied,
    setFlags: denied,
    schedule: denied,
    getScheduled: denied,
    updateScheduled: denied,
    cancelScheduled: denied,
    addBlock: denied,
    removeBlock: denied,
    getForward: denied,
    registerForward: denied,
    updateForward: denied,
    removeForward: denied,
    getPrivateMailbox: denied,
    setPrivateMailbox: denied,
  };
}

/** Build the mail api from the shell ApiClient (fed in composition, faked in tests). */
export function createMailApi(api: ApiClient): MailApi {
  return {
    listManagedMailboxes: () =>
      api.request<mail.MailManagedMailboxList>({ method: "GET", path: `${MAIL}/managed-mailboxes` }).then((r) => r.items),
    forManaged: (userId) => createManagedMailApi(api, userId),
    send: (req, opts) =>
      api.request<SendMailResponse, SendMailRequest>({
        method: "POST",
        path: `${MAIL}/outbox`,
        body: req,
        ...(opts?.idempotencyKey ? { headers: { [IDEMPOTENCY_HEADER]: opts.idempotencyKey } } : {}),
      }),
    listInbox: (query) => {
      const q: Record<string, string | number | boolean | undefined> = {};
      if (query?.limit !== undefined) q.limit = query.limit;
      if (query?.cursor !== undefined) q.cursor = query.cursor;
      if (query?.threadId !== undefined) q.threadId = query.threadId;
      if (query?.q !== undefined) q.q = query.q;
      if (query?.folder !== undefined) q.folder = query.folder;
      if (query?.withTotal === false) q.withTotal = "0";
      putFilters(q, query?.filters);
      const hasQuery = Object.keys(q).length > 0;
      return api.request<mail.MailMessagePage>({ method: "GET", path: `${MAIL}/messages`, ...(hasQuery ? { query: q } : {}) });
    },
    counts: () => api.request<mail.MailFolderCounts>({ method: "GET", path: `${MAIL}/counts` }),
    getMessage: (id) => api.request<MailMessageDetail>({ method: "GET", path: `${MAIL}/messages/${encodeURIComponent(id)}` }),
    getThread: (threadId) => api.request<MailThread>({ method: "GET", path: `${MAIL}/threads/${encodeURIComponent(threadId)}` }),
    markRead: (id) => api.request<MailMessageState>({ method: "POST", path: `${MAIL}/messages/${encodeURIComponent(id)}/read` }),
    bulkAction: async (folder, action) => {
      await api.request<unknown, mail.MailBulkRequest>({ method: "POST", path: `${MAIL}/bulk`, body: { folder, action } });
    },
    setReadState: async (ids, read) => {
      await api.request<unknown, mail.MailReadStateRequest>({ method: "POST", path: `${MAIL}/read-state`, body: { ids, read } });
    },
    listDrafts: () => api.request<{ items: mail.MailDraft[] }>({ method: "GET", path: `${MAIL}/drafts` }).then((r) => r.items),
    saveDraft: (id, draft) => api.request<mail.MailDraft, mail.MailDraftInput>({ method: "PUT", path: `${MAIL}/drafts/${encodeURIComponent(id)}`, body: draft }),
    deleteDraft: async (id) => {
      await api.request({ method: "DELETE", path: `${MAIL}/drafts/${encodeURIComponent(id)}` });
    },
    addDraftAttachment: (id, input) =>
      api.request<mail.MailAttachment, mail.MailAttachmentInput>({ method: "POST", path: `${MAIL}/drafts/${encodeURIComponent(id)}/attachments`, body: input }),
    removeDraftAttachment: async (id, attId) => {
      await api.request({ method: "DELETE", path: `${MAIL}/drafts/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attId)}` });
    },
    listTemplates: () => api.request<mail.MailTemplateList>({ method: "GET", path: `${MAIL}/templates` }).then((r) => r.items),
    saveTemplate: (id, input) => api.request<mail.MailTemplate, mail.MailTemplateInput>({ method: "PUT", path: `${MAIL}/templates/${encodeURIComponent(id)}`, body: input }),
    deleteTemplate: async (id) => {
      await api.request({ method: "DELETE", path: `${MAIL}/templates/${encodeURIComponent(id)}` });
    },
    listSendAs: () => api.request<mail.MailSendAsList>({ method: "GET", path: `${MAIL}/send-as` }).then((r) => r.items),
    listSent: (query) => {
      const q: Record<string, string | number | boolean | undefined> = {};
      if (query?.limit !== undefined) q.limit = query.limit;
      if (query?.cursor !== undefined) q.cursor = query.cursor;
      if (query?.q !== undefined) q.q = query.q;
      putFilters(q, query?.filters);
      const hasQuery = Object.keys(q).length > 0;
      return api.request<Paginated<MailSentListItem>>({ method: "GET", path: `${MAIL}/sent`, ...(hasQuery ? { query: q } : {}) });
    },
    getSent: (id) => api.request<MailSentDetail>({ method: "GET", path: `${MAIL}/sent/${encodeURIComponent(id)}` }),
    downloadAttachment: (kind, messageId, attId) => api.download(attachmentDownloadPath(kind, messageId, attId) as `/api/v1/${string}`),
    listFlags: () =>
      api
        .request<{ items: mail.MailThreadFlags[] }>({ method: "GET", path: `${MAIL}/flags` })
        .then((r) => r.items),
    setFlags: (threadId, patch) =>
      api.request<mail.MailThreadFlags, mail.MailThreadFlagsPatch>({ method: "POST", path: `${MAIL}/flags/${encodeURIComponent(threadId)}`, body: patch }),
    schedule: (req) => api.request<ScheduleMailResponse, ScheduleMailRequest>({ method: "POST", path: `${MAIL}/scheduled`, body: req }),
    listScheduled: (query) => {
      const q: Record<string, string | number | boolean | undefined> = {};
      if (query?.limit !== undefined) q.limit = query.limit;
      if (query?.cursor !== undefined) q.cursor = query.cursor;
      const hasQuery = Object.keys(q).length > 0;
      return api.request<Paginated<ScheduledSendListItem>>({ method: "GET", path: `${MAIL}/scheduled`, ...(hasQuery ? { query: q } : {}) });
    },
    getScheduled: (id) => api.request<ScheduledSendDetail>({ method: "GET", path: `${MAIL}/scheduled/${encodeURIComponent(id)}` }),
    updateScheduled: (id, patch) => api.request<ScheduledSendDetail, ScheduleMailPatch>({ method: "PATCH", path: `${MAIL}/scheduled/${encodeURIComponent(id)}`, body: patch }),
    cancelScheduled: (id) => api.request<{ id: string; status: "canceled" }>({ method: "DELETE", path: `${MAIL}/scheduled/${encodeURIComponent(id)}` }),
    listBlocks: () => api.request<{ items: mail.MailSenderBlock[] }>({ method: "GET", path: `${MAIL}/blocks` }).then((r) => r.items),
    addBlock: (req) => api.request<mail.MailSenderBlock, mail.MailSenderBlockRequest>({ method: "POST", path: `${MAIL}/blocks`, body: req }),
    removeBlock: (value) => api.request<{ value: string; blocked: false }>({ method: "DELETE", path: `${MAIL}/blocks/${encodeURIComponent(value)}` }),
    avatars: (emails) => api.request<mail.MailAvatarsResponse, mail.MailAvatarsRequest>({ method: "POST", path: `${MAIL}/avatars`, body: { emails } }),
    getForward: () => api.request<mail.MailForwardSetting>({ method: "GET", path: `${MAIL}/forward` }),
    registerForward: (req) => api.request<mail.MailForwardSetting, mail.MailForwardRegisterRequest>({ method: "PUT", path: `${MAIL}/forward`, body: req }),
    updateForward: (patch) => api.request<mail.MailForwardSetting, mail.MailForwardPatch>({ method: "PATCH", path: `${MAIL}/forward`, body: patch }),
    removeForward: () => api.request<mail.MailForwardSetting>({ method: "DELETE", path: `${MAIL}/forward` }),
    getPrivateMailbox: () => api.request<mail.MailPrivateMailboxSetting>({ method: "GET", path: `${MAIL}/private-mailbox` }),
    setPrivateMailbox: (enabled) =>
      api.request<mail.MailPrivateMailboxSetting, { enabled: boolean }>({ method: "PUT", path: `${MAIL}/private-mailbox`, body: { enabled } }),
  };
}

// ---- compose form helpers (pure; unit-tested) ----

/** Parse a comma / newline / semicolon separated recipient string into MailAddress[].
 *  `Name <a@b.com>` and bare `a@b.com` are both accepted. Invalid tokens are dropped
 *  from the result and returned separately so the form can flag them. */
export function parseRecipients(raw: string): { recipients: mail.MailAddress[]; invalid: string[] } {
  const tokens = raw
    .split(/[,;\n]/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const recipients: mail.MailAddress[] = [];
  const invalid: string[] = [];
  for (const tok of tokens) {
    const named = /^(.*?)<([^>]+)>$/.exec(tok);
    const name = named ? named[1]!.trim() : "";
    const email = (named ? named[2]! : tok).trim();
    if (isValidEmail(email)) recipients.push(name ? { email, name } : { email });
    else invalid.push(tok);
  }
  return { recipients, invalid };
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(email);
}

// ---- attachments (attachments slice) ----
/** Per-file ceiling mirrored from the gateway (MAX_ATTACHMENT_BYTES). */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** Per-message total ceiling mirrored from the gateway (MAX_ATTACHMENTS_TOTAL_BYTES). */
export const MAX_ATTACHMENTS_TOTAL_BYTES = 25 * 1024 * 1024;
/** Max attachment count mirrored from the gateway (MAX_ATTACHMENTS_PER_MESSAGE). */
export const MAX_ATTACHMENTS = 10;

/** Standard base64 of an ArrayBuffer (chunked so a large file never blows the call stack). */
export function bufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Read a browser File into the gateway's MailAttachmentInput (base64 body). */
export async function fileToAttachment(file: File): Promise<mail.MailAttachmentInput> {
  const buf = await file.arrayBuffer();
  return {
    filename: file.name,
    contentType: file.type || "application/octet-stream",
    contentBase64: bufferToBase64(buf),
  };
}

/** Same-origin download path for a stored attachment (the gateway streams the R2 body with
 *  a download disposition). Used by the MailApi download call (session-authorized fetch). */
export function attachmentDownloadPath(kind: AttachmentSource, messageId: string, attId: string): string {
  return `${MAIL}/${kind}/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attId)}`;
}

/** Trigger a browser "Save as" for an in-memory Blob (from downloadAttachment). */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke on the next tick so the click's navigation has grabbed the URL first.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Human-readable byte size (KB/MB) for the attachment chips. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
