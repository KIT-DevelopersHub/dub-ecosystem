// 予約送信 (scheduled send) UX in the assembled GmailApp: the compose window's clock
// action schedules a future send via MailApi.schedule, and the 予約済み folder lists parked
// sends with a working 取消 (cancel). Same fake-MailApi harness as the other gmail tests.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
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
    getScheduled: vi.fn(),
    updateScheduled: vi.fn(),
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

function wrap(ui: ReactNode, api: MailApi): JSX.Element {
  return <MailApiProvider value={api}>{ui}</MailApiProvider>;
}

const futureLocal = "2099-01-01T09:00";

describe("ComposeWindow — scheduled send (予約送信)", () => {
  it("schedules a future send via MailApi.schedule and closes the window", async () => {
    const api = fakeApi();
    render(wrap(<GmailApp />, api));
    await userEvent.click(await screen.findByTestId("fe2-mail-compose-open"));
    await screen.findByTestId("fe2-mail-compose-window");

    // Fill To + subject/body.
    await userEvent.type(screen.getByTestId("fe2-mail-compose-to"), "recipient@example.com,");
    await userEvent.type(screen.getByTestId("fe2-mail-compose-subject"), "予約テスト");
    await userEvent.type(screen.getByTestId("fe2-mail-compose-body"), "あとで送る本文");

    // Open the schedule popover, pick a future time, confirm.
    await userEvent.click(screen.getByTestId("fe2-mail-compose-schedule-open"));
    const input = await screen.findByTestId("fe2-mail-compose-schedule-input");
    await userEvent.clear(input);
    await userEvent.type(input, futureLocal);
    await userEvent.click(screen.getByTestId("fe2-mail-compose-schedule-confirm"));

    await waitFor(() => expect(api.schedule).toHaveBeenCalledTimes(1));
    const req = (api.schedule as unknown as { mock: { calls: [mail.ScheduleMailRequest][] } }).mock.calls[0]![0];
    expect(req.subject).toBe("予約テスト");
    expect(req.to[0]!.email).toBe("recipient@example.com");
    expect(Date.parse(req.scheduledAt)).toBeGreaterThan(Date.now());
    // Window closed after scheduling.
    await waitFor(() => expect(screen.queryByTestId("fe2-mail-compose-window")).toBeNull());
  });

  it("rejects a past time (does not call schedule)", async () => {
    const api = fakeApi();
    render(wrap(<GmailApp />, api));
    await userEvent.click(await screen.findByTestId("fe2-mail-compose-open"));
    await userEvent.type(screen.getByTestId("fe2-mail-compose-to"), "recipient@example.com,");
    await userEvent.click(screen.getByTestId("fe2-mail-compose-schedule-open"));
    const input = await screen.findByTestId("fe2-mail-compose-schedule-input");
    await userEvent.clear(input);
    await userEvent.type(input, "2000-01-01T09:00");
    await userEvent.click(screen.getByTestId("fe2-mail-compose-schedule-confirm"));
    expect(api.schedule).not.toHaveBeenCalled();
    expect(screen.getByTestId("fe2-mail-compose-schedule-popover")).toHaveTextContent("未来の日時");
  });
});

describe("予約済み folder", () => {
  const parked: mail.ScheduledSendListItem = {
    id: "sch_1",
    to: [{ email: "recipient@example.com" }],
    subject: "予約中のメール",
    snippet: "本文プレビュー",
    scheduledAt: "2099-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "scheduled",
  };

  it("lists parked sends and cancels one via MailApi.cancelScheduled", async () => {
    const api = fakeApi({ listScheduled: vi.fn().mockResolvedValueOnce({ items: [parked], nextCursor: null }).mockResolvedValue({ items: [], nextCursor: null }) });
    render(wrap(<GmailApp />, api));
    // Navigate to the 予約済み folder.
    await userEvent.click(await screen.findByTestId("fe2-mail-folder-scheduled"));
    const row = await screen.findByTestId("fe2-mail-scheduled-row");
    expect(row).toHaveTextContent("予約中のメール");

    await userEvent.click(within(row).getByTestId("fe2-mail-scheduled-cancel"));
    await waitFor(() => expect(api.cancelScheduled).toHaveBeenCalledWith("sch_1"));
    // Optimistically removed from the list.
    await waitFor(() => expect(screen.queryByTestId("fe2-mail-scheduled-row")).toBeNull());
  });

  // Regression (2026-11-24): 編集 cancels the parked row and reopens it prefilled. That
  // compose counted as "unchanged", so ✕ dropped it without a draft — the mail was then
  // neither 予約済み nor 下書き. It must land in 下書き like any user-written text.
  it("編集 then ✕ keeps the mail as a draft (never lost)", async () => {
    const detail: mail.ScheduledSendDetail = {
      ...parked,
      cc: [{ email: "cc@example.com" }],
      textBody: "予約していた本文",
    };
    const api = fakeApi({
      listScheduled: vi.fn().mockResolvedValueOnce({ items: [parked], nextCursor: null }).mockResolvedValue({ items: [], nextCursor: null }),
      getScheduled: vi.fn().mockResolvedValue(detail),
    });
    render(wrap(<GmailApp />, api));
    await userEvent.click(await screen.findByTestId("fe2-mail-folder-scheduled"));
    const row = await screen.findByTestId("fe2-mail-scheduled-row");

    await userEvent.click(within(row).getByTestId("fe2-mail-scheduled-edit"));
    await waitFor(() => expect(api.cancelScheduled).toHaveBeenCalledWith("sch_1"));
    await screen.findByTestId("fe2-mail-compose-window");

    // Close right away, without touching the text.
    await userEvent.click(screen.getByTestId("fe2-mail-compose-close"));
    await waitFor(() => expect(api.saveDraft).toHaveBeenCalled());
    const saved = (api.saveDraft as unknown as { mock: { calls: [string, mail.MailDraftInput][] } }).mock.calls.at(-1)![1];
    expect(saved.subject).toBe("予約中のメール");
    expect(saved.body).toBe("予約していた本文");
    expect(saved.to).toContain("recipient@example.com");
  });
});
