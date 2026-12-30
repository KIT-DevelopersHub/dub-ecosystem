// 定例 Meeting のテスト。demo transport が /meetings/teirei の契約に応答すること (REAL api-client 経由・カレンダーの
// 繰り返しの定例だけが並ぶ) と、画面のスケルトン・空表示・権限の出し分け・作成の楽観反映と巻き戻し・URL での紐付け・埋め込み。
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import type { identity, teirei } from "@dub/types";
import { describe, expect, it, vi } from "vitest";
import { editorPermissions, FakeAuthProvider, viewerPermissions } from "../../auth/test-support.tsx";
import { ApiError, createApiClient } from "../../lib/api-client.tsx";
import { createDemoFetch } from "../../lib/demo-seed.tsx";
import { createTeireiApi, TeireiApiProvider, type TeireiApi } from "./TeireiProvider.tsx";
import { TeireiScreen } from "./TeireiScreen.tsx";

const EDITOR = editorPermissions("teirei", []);
const VIEWER = viewerPermissions("teirei", []);
const FILE = "1g4uu79RGjxW0loVATtNmAp7uPHKlQNlP8C5z9EM4DbU";

const slidesDoc: teirei.MeetingDoc = { meetingId: "mtg_all", date: "2020-01-06", kind: "slides", fileId: FILE, name: "全体定例 資料 2020-01-06", origin: "template", createdBy: "u", createdAt: "x" };

function meetingOf(over: Partial<teirei.TeireiMeeting> = {}): teirei.TeireiMeeting {
  return {
    id: "mtg_all", title: "全体定例", recurrence: "weekly", startsAt: "2019-12-30T11:05:00.000Z", durationMinutes: 60, until: null,
    targetName: "全体", meetUrl: null, htmlLink: null,
    settings: { minutesTemplateId: null, slidesTemplateId: "tpl_slides_0000001", folderId: null },
    occurrences: [
      { date: "2020-01-13", startsAt: "", minutes: null, slides: null },
      { date: "2020-01-06", startsAt: "", minutes: null, slides: slidesDoc },
    ],
    ...over,
  };
}

function fakeApi(over: Partial<TeireiApi> = {}, items = [meetingOf()]): TeireiApi {
  return {
    list: vi.fn(async () => ({ items, account: { email: "hackit@gmail.com" } })),
    createDoc: vi.fn(async (m, d, k, b) => ({ doc: { ...slidesDoc, meetingId: m, date: d, kind: k, origin: b.from, fileId: "new_file_000000001" }, sharedRoles: [] })),
    linkDoc: vi.fn(async (m, d, k) => ({ ...slidesDoc, meetingId: m, date: d, kind: k, origin: "linked" as const, name: "貼ったファイル" })),
    unlinkDoc: vi.fn(async () => undefined),
    saveSettings: vi.fn(async () => ({ minutesTemplateId: null, slidesTemplateId: null, folderId: null })),
    getAgenda: vi.fn(async (m, d) => ({ meetingId: m, date: d, items: [] })),
    saveAgenda: vi.fn(async (m, d, b) => ({ meetingId: m, date: d, items: b.items.map((i: teirei.UpdateAgendaRequest["items"][number], n: number) => ({ id: i.id ?? `agd_${n}`, title: i.title, minutes: i.minutes ?? null, slidePageId: i.slidePageId ?? null, status: i.status ?? ("todo" as const) })) })),
    listCalendarMinutes: vi.fn(async () => ({ items: [] })),
    ...over,
  };
}

function mount(api: TeireiApi, permissions: readonly identity.PermissionKey[] = EDITOR) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <FakeAuthProvider permissions={[...permissions]}>
          <TeireiApiProvider value={api}><TeireiScreen /></TeireiApiProvider>
        </FakeAuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const pick = (date: string) => fireEvent.change(screen.getByTestId("fe2-teirei-occurrence"), { target: { value: date } });

describe("定例 Meeting demo transport", () => {
  it("lists the demo calendar's recurring meetings, creates from the previous one, links and unlinks", async () => {
    const api = createTeireiApi(createApiClient({ baseUrl: "http://demo", fetchImpl: createDemoFetch() }));
    const res = await api.list();
    expect(res.items.map((m) => m.title)).toContain("全体定例");
    expect(res.items.map((m) => m.title)).not.toContain("Hackit 秋 キックオフ"); // 単発は出ない
    const all = res.items.find((m) => m.id === "mtg_all")!;
    const withSlides = all.occurrences.find((o) => o.slides !== null)!;
    const later = all.occurrences.find((o) => o.date > withSlides.date)!;
    const created = await api.createDoc("mtg_all", later.date, "slides", { from: "previous" });
    expect(created.doc).toMatchObject({ origin: "previous", kind: "slides" });
    await expect(api.createDoc("mtg_all", later.date, "slides", { from: "blank" })).rejects.toMatchObject({ status: 409 });
    await expect(api.linkDoc("mtg_all", later.date, "minutes", { url: "https://example.com" })).rejects.toMatchObject({ status: 400 });
    expect((await api.linkDoc("mtg_all", later.date, "minutes", { url: `https://docs.google.com/document/d/${FILE}/edit` })).origin).toBe("linked");
    await api.unlinkDoc("mtg_all", later.date, "minutes");
    expect((await api.list()).items.find((m) => m.id === "mtg_all")!.occurrences.find((o) => o.date === later.date)!.minutes).toBeNull();
  });
});

describe("TeireiScreen", () => {
  it("shows a skeleton while loading, then the empty state", async () => {
    let resolve: (v: teirei.ListTeireiResponse) => void = () => {};
    mount(fakeApi({ list: () => new Promise((r) => { resolve = r; }) }));
    expect(screen.getByTestId("fe2-teirei-skeleton")).toBeInTheDocument();
    act(() => resolve({ items: [], account: { email: "a@b" } }));
    expect(await screen.findByTestId("fe2-teirei-empty")).toBeInTheDocument();
  });

  it("embeds the linked Google Slides with an open-in-Google link", async () => {
    mount(fakeApi());
    await screen.findByTestId("fe2-teirei-occurrence");
    pick("2020-01-06");
    const frame = await screen.findByTestId("fe2-teirei-embed");
    expect(frame.getAttribute("src")).toBe(`https://docs.google.com/presentation/d/${FILE}/embed?start=false&loop=false`);
    expect(screen.getByTestId("fe2-teirei-open-slides").getAttribute("href")).toBe(`https://docs.google.com/presentation/d/${FILE}/edit`);
  });

  it("creates the next slides from the previous occurrence optimistically", async () => {
    let finish: (v: teirei.CreateDocResponse) => void = () => {};
    const api = fakeApi({ createDoc: vi.fn(() => new Promise<teirei.CreateDocResponse>((r) => { finish = r; })) });
    mount(api);
    await screen.findByTestId("fe2-teirei-occurrence");
    pick("2020-01-13");
    fireEvent.click(await screen.findByTestId("fe2-teirei-create-previous-slides"));
    await waitFor(() => expect(api.createDoc).toHaveBeenCalledWith("mtg_all", "2020-01-13", "slides", { from: "previous" }));
    expect(await screen.findByTestId("fe2-teirei-preview-skeleton")).toBeInTheDocument();
    await act(async () => finish({ doc: { ...slidesDoc, date: "2020-01-13", origin: "previous", fileId: "new_file_000000001" }, sharedRoles: ["開発"] }));
    expect((await screen.findByTestId("fe2-teirei-embed")).getAttribute("src")).toContain("new_file_000000001");
  });

  it("rolls back and explains when creation fails", async () => {
    const { ApiError } = await import("../../lib/api-client.tsx");
    const err = new ApiError(400, { error: { code: "VALIDATION_FAILED", message: "x", retryable: false, details: [{ field: "from", reason: "no_template" }] } });
    mount(fakeApi({ createDoc: vi.fn(async () => { throw err; }) }));
    await screen.findByTestId("fe2-teirei-occurrence");
    pick("2020-01-13");
    fireEvent.click(await screen.findByTestId("fe2-teirei-create-template-slides"));
    expect(await screen.findByText(/テンプレートが設定されていません/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("fe2-teirei-empty-slides")).toBeInTheDocument());
  });

  it("links an existing Drive file by URL", async () => {
    const api = fakeApi();
    mount(api);
    await screen.findByTestId("fe2-teirei-occurrence");
    pick("2020-01-13");
    fireEvent.click(screen.getByRole("tab", { name: /議事録/ }));
    fireEvent.change(screen.getByTestId("fe2-teirei-link-url-minutes"), { target: { value: `https://docs.google.com/document/d/${FILE}/edit` } });
    fireEvent.click(screen.getByTestId("fe2-teirei-link-minutes"));
    await waitFor(() => expect(api.linkDoc).toHaveBeenCalledWith("mtg_all", "2020-01-13", "minutes", { url: `https://docs.google.com/document/d/${FILE}/edit` }));
    expect(await screen.findByText("貼ったファイル")).toBeInTheDocument();
  });

  it("agenda: adds an item, starts it, and embeds the slide page of the item in progress", async () => {
    const api = fakeApi();
    mount(api);
    await screen.findByTestId("fe2-teirei-occurrence");
    pick("2020-01-06");
    await screen.findByTestId("fe2-teirei-agenda");
    fireEvent.change(screen.getByTestId("fe2-teirei-agenda-title"), { target: { value: "今週の報告" } });
    fireEvent.change(screen.getByTestId("fe2-teirei-agenda-minutes"), { target: { value: "10" } });
    fireEvent.change(screen.getByTestId("fe2-teirei-agenda-page"), { target: { value: "g_page_1" } });
    fireEvent.click(screen.getByTestId("fe2-teirei-agenda-add"));
    await waitFor(() => expect(api.saveAgenda).toHaveBeenCalledWith("mtg_all", "2020-01-06", { items: [{ title: "今週の報告", minutes: 10, slidePageId: "g_page_1" }] }));
    fireEvent.click(await screen.findByTestId("fe2-teirei-agenda-start-agd_0"));
    const slide = await screen.findByTestId("fe2-teirei-agenda-slide");
    expect(slide.querySelector("iframe")!.getAttribute("src")).toBe(`https://docs.google.com/presentation/d/${FILE}/embed?start=false&loop=false#slide=id.g_page_1`);
    fireEvent.click(screen.getByTestId("fe2-teirei-agenda-done-agd_0"));
    await waitFor(() => expect(screen.queryByTestId("fe2-teirei-agenda-slide")).toBeNull());
  });

  it("agenda: a viewer sees the list but gets no controls", async () => {
    mount(fakeApi({ getAgenda: vi.fn(async (m, d) => ({ meetingId: m, date: d, items: [{ id: "a1", title: "報告", minutes: null, slidePageId: null, status: "todo" as const }] })) }), VIEWER);
    await screen.findByTestId("fe2-teirei-agenda-item-a1");
    expect(screen.queryByTestId("fe2-teirei-agenda-start-a1")).toBeNull();
    expect(screen.queryByTestId("fe2-teirei-agenda-add")).toBeNull();
  });

  it("disables writes for a viewer but still shows the embed", async () => {
    mount(fakeApi(), VIEWER);
    await screen.findByTestId("fe2-teirei-occurrence");
    pick("2020-01-13");
    expect(screen.getByTestId("fe2-teirei-create-blank-slides")).toBeDisabled();
    expect(screen.getByTestId("fe2-teirei-link-url-slides")).toBeDisabled();
    expect(screen.queryByTestId("fe2-teirei-settings-open")).toBeNull();
    pick("2020-01-06");
    expect(await screen.findByTestId("fe2-teirei-embed")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-teirei-unlink-slides")).toBeDisabled();
  });

  it("Meet の記録: shows only the selected occurrence's notes (folded transcript), and a pending badge", async () => {
    const item = (date: string, over: Record<string, unknown> = {}) => ({ date, conferenceRecord: `conferenceRecords/${date}`, notes: null, transcript: null, pending: false, ...over });
    const api = fakeApi({
      listCalendarMinutes: vi.fn(async () => ({
        items: [item("2020-01-06", { notes: "決定: 来週リリース", transcript: "山田：お願いします" }), item("2020-01-13", { pending: true }), item("2019-12-30", { notes: "別の回のメモ" })],
      })),
    });
    mount(api);
    await screen.findByTestId("fe2-teirei-occurrence");
    pick("2020-01-06");
    expect(await screen.findByTestId("fe2-teirei-meetrecord-notes")).toHaveTextContent("決定: 来週リリース");
    expect(screen.queryByText("別の回のメモ")).toBeNull();
    expect((screen.getByTestId("fe2-teirei-meetrecord-transcript") as HTMLDetailsElement).open).toBe(false);
    expect(api.listCalendarMinutes).toHaveBeenCalledWith("mtg_all");
    pick("2020-01-13");
    expect(await screen.findByTestId("fe2-teirei-meetrecord-pending")).toBeInTheDocument();
  });

  it("Meet の記録: empty message, and a 403 says who can see it (not an error)", async () => {
    mount(fakeApi());
    await screen.findByTestId("fe2-teirei-occurrence");
    expect(await screen.findByTestId("fe2-teirei-meetrecord-empty")).toBeInTheDocument();
  });

  it("Meet の記録: 403 says who can see it", async () => {
    const forbidden = new ApiError(403, { error: { code: "FORBIDDEN", message: "forbidden" } } as never);
    mount(fakeApi({ listCalendarMinutes: vi.fn(async () => Promise.reject(forbidden)) }), VIEWER);
    expect(await screen.findByTestId("fe2-teirei-meetrecord-forbidden")).toBeInTheDocument();
    expect(screen.queryByTestId("fe2-teirei-meetrecord-error")).toBeNull();
  });
});
