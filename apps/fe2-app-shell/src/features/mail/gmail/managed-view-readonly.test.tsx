// #948 (T-181): another member's mailbox is read-only on screen too — no archive / delete / read /
// star / select / block / reply controls or keys while viewing; the user's own mailbox is unchanged.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { mail } from "@dub/types";
import type { MailApi } from "../mailApi.tsx";
import { MailApiProvider } from "../MailProvider.tsx";
import { GmailApp } from "./GmailApp.tsx";

function fakeApi(over: Partial<MailApi> = {}): MailApi {
  return {
    send: vi.fn().mockResolvedValue({ messageId: "m", provider: "resend", acceptedAt: "t" }),
    listInbox: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getMessage: vi.fn(),
    getThread: vi.fn(),
    markRead: vi.fn().mockResolvedValue({ read: true }),
    listSent: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getSent: vi.fn(),
    downloadAttachment: vi.fn().mockResolvedValue(new Blob(["x"])),
    listFlags: vi.fn().mockResolvedValue([]),
    setFlags: vi.fn().mockResolvedValue({ threadId: "t", starred: false, archived: false, trashed: false, purged: false }),
    schedule: vi.fn().mockResolvedValue({ id: "sch", scheduledAt: "2099-01-01T00:00:00.000Z", status: "scheduled" }),
    listScheduled: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getScheduled: vi.fn().mockResolvedValue({ id: "sch", to: [], subject: "s", snippet: "", scheduledAt: "2099-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", status: "scheduled", textBody: "b" }),
    updateScheduled: vi.fn().mockResolvedValue({ id: "sch", to: [], subject: "s", snippet: "", scheduledAt: "2099-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", status: "scheduled", textBody: "b" }),
    cancelScheduled: vi.fn().mockResolvedValue({ id: "sch", status: "canceled" }),
    setReadState: vi.fn().mockResolvedValue(undefined),
    bulkAction: vi.fn().mockResolvedValue(undefined),
    listDrafts: vi.fn().mockResolvedValue([]),
    saveDraft: vi.fn().mockImplementation((id: string, d: object) => Promise.resolve({ ...d, id, updatedAt: "2026-01-01T00:00:00.000Z", attachments: [] })),
    deleteDraft: vi.fn().mockResolvedValue(undefined),
    addDraftAttachment: vi.fn().mockResolvedValue({ id: "datt", filename: "f", contentType: "text/plain", sizeBytes: 1 }),
    removeDraftAttachment: vi.fn().mockResolvedValue(undefined),
    listTemplates: vi.fn().mockResolvedValue([]),
    saveTemplate: vi.fn().mockImplementation((id: string, t: object) => Promise.resolve({ ...t, id, updatedAt: "2026-01-01T00:00:00.000Z" })),
    deleteTemplate: vi.fn().mockResolvedValue(undefined),
    listBlocks: vi.fn().mockResolvedValue([]),
    addBlock: vi.fn().mockImplementation((req: { value: string; kind?: "address" | "domain" }) => Promise.resolve({ value: req.value.toLowerCase(), kind: req.kind ?? "address", createdAt: "2026-01-01T00:00:00.000Z" })),
    getForward: vi.fn().mockResolvedValue({ target: null, status: "none", enabled: false, active: false, available: true, requestedAt: null, verifiedAt: null, lastResult: null, lastError: null, lastAt: null }),
    registerForward: vi.fn(),
    updateForward: vi.fn(),
    removeForward: vi.fn(),
    getPrivateMailbox: vi.fn(),
    setPrivateMailbox: vi.fn(),
    avatars: vi.fn().mockResolvedValue({ avatars: {} }),
    removeBlock: vi.fn().mockImplementation((value: string) => Promise.resolve({ value, blocked: false })),
    counts: vi.fn().mockRejectedValue(new Error("no counts")),
    ...over,
  };
}

const A1: mail.MailManagedMailbox = { userId: "usr_a1", name: "山田 花子", relation: "squad" };

function item(id: string, threadId: string, subject: string): mail.MailMessageListItem {
  return {
    id,
    messageId: `<${id}@x>`,
    threadId,
    mailbox: "info",
    from: { email: "sponsor@partner.example", name: "協賛 担当" },
    to: [{ email: "a1@developershub.jp" }],
    subject,
    snippet: "ご相談です",
    receivedAt: "2026-11-20T00:00:00.000Z",
    read: false,
  } as mail.MailMessageListItem;
}

function threadOf(i: mail.MailMessageListItem): mail.MailThread {
  return {
    id: i.threadId,
    messages: [{ ...i, textBody: "本文です", attachments: [{ id: "att1", filename: "見積.pdf", contentType: "application/pdf", sizeBytes: 10 }] } as mail.MailMessageDetail],
  };
}

const WRITE_LABELS = ["アーカイブ", "削除", "既読にする", "未読にする", "スターを付ける", "スターを外す", "スレッドを選択", "すべて選択", "その他の操作", "返信不要にする"];
const WRITE_TESTIDS = ["fe2-mail-reply", "fe2-mail-reply-all", "fe2-mail-forward", "fe2-mail-star", "fe2-mail-select-all", "fe2-mail-more", "fe2-mail-compose-open"];

function noWriteControls(): void {
  for (const l of WRITE_LABELS) expect(screen.queryByLabelText(l), l).not.toBeInTheDocument();
  for (const id of WRITE_TESTIDS) expect(screen.queryByTestId(id), id).not.toBeInTheDocument();
}

describe("閲覧中は書き込みの操作を出さない", () => {
  it("shows no write controls on the list or in the open thread, ignores write keys, but shows attachments", async () => {
    const i = item("mailin_a1", "thr_a1", "協賛のご相談");
    const managed = fakeApi({ listInbox: vi.fn().mockResolvedValue({ items: [i], nextCursor: null }), getThread: vi.fn().mockResolvedValue(threadOf(i)) });
    const own = fakeApi({ listManagedMailboxes: vi.fn().mockResolvedValue([A1]), forManaged: vi.fn().mockReturnValue(managed) });
    render(
      <MailApiProvider value={own}>
        <GmailApp />
      </MailApiProvider>,
    );
    await userEvent.click(await screen.findByTestId("fe2-mail-mailbox-select-trigger"));
    await userEvent.click(await screen.findByTestId("fe2-mail-mailbox-option-usr_a1"));
    const row = await screen.findByText("協賛のご相談");
    await userEvent.hover(row);
    noWriteControls();
    expect(screen.getByTestId("fe2-mail-refresh")).toBeInTheDocument();

    await userEvent.click(row);
    await screen.findByTestId("fe2-mail-thread");
    expect(await screen.findByTestId("fe2-mail-attachment")).toBeInTheDocument();
    noWriteControls();
    expect(screen.getByTestId("fe2-mail-thread-back")).toBeInTheDocument();

    for (const k of ["s", "e", "#", "I", "U", "x", "z", "r", "a", "f", "c"]) await userEvent.keyboard(k);
    await new Promise((r) => setTimeout(r, 20));
    for (const write of ["markRead", "setReadState", "setFlags", "bulkAction", "send", "saveDraft"] as const) {
      expect(managed[write], write).not.toHaveBeenCalled();
      expect(own[write], write).not.toHaveBeenCalled();
    }
    expect(screen.queryByTestId("fe2-mail-compose-window")).not.toBeInTheDocument();
  });

  it("still shows them on the user's own mailbox", async () => {
    const i = item("mailin_own", "thr_own", "自分宛ての件");
    const own = fakeApi({
      listInbox: vi.fn().mockResolvedValue({ items: [i], nextCursor: null }),
      getThread: vi.fn().mockResolvedValue(threadOf(i)),
      listManagedMailboxes: vi.fn().mockResolvedValue([A1]),
    });
    render(
      <MailApiProvider value={own}>
        <GmailApp />
      </MailApiProvider>,
    );
    const row = await screen.findByText("自分宛ての件");
    expect(screen.getByLabelText("スレッドを選択")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-mail-select-all")).toBeInTheDocument();
    await userEvent.click(row);
    await screen.findByTestId("fe2-mail-thread");
    await waitFor(() => expect(screen.getByLabelText("アーカイブ")).toBeInTheDocument());
    expect(screen.getByLabelText("削除")).toBeInTheDocument();
    expect(screen.getByLabelText("スターを付ける")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-mail-more")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-mail-reply")).toBeInTheDocument();
  });
});
