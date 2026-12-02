// 定例 Meeting のテスト。demo transport が /events/:id/teirei の契約に応答すること (REAL api-client 経由) と、
// 画面のイベント未選択・スケルトン・空表示・権限の出し分け・次の回の楽観作成・自動保存・発表モード。
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import { teirei, type identity } from "@dub/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCurrentEventStore } from "@dub/fe3-event-action";
import { editorPermissions, FakeAuthProvider, viewerPermissions } from "../../auth/test-support.tsx";
import { createApiClient } from "../../lib/api-client.tsx";
import { createDemoFetch } from "../../lib/demo-seed.tsx";
import { createTeireiApi, TeireiApiProvider, type TeireiApi } from "./TeireiProvider.tsx";
import { TeireiScreen } from "./TeireiScreen.tsx";

const EDITOR = editorPermissions("teirei", []);
const VIEWER = viewerPermissions("teirei", []);
const settings = { title: "全体定例", weekday: 1, startTime: "20:00", location: "Lab2 206", url: "" };

const MEETING: teirei.Meeting = {
  ...settings, id: "tmtg_1", eventId: "evt_1", version: 1, sessionCount: 1, latestSession: { id: "tses_16", number: 16, date: "2026-11-30" },
  createdBy: "usr_1", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
};

function session16(): teirei.MeetingSession {
  const content = teirei.defaultContent();
  content.homework = [{ id: "hw_1", text: "会場の見積もり", assignee: "当日運営", due: null, done: false, fromNumber: null }];
  return { id: "tses_16", meetingId: "tmtg_1", eventId: "evt_1", number: 16, date: "2026-11-30", content, version: 1, createdBy: "usr_1", createdAt: "x", updatedAt: "x" };
}

function fakeApi(over: Partial<TeireiApi> = {}): TeireiApi {
  return {
    list: vi.fn(async () => ({ items: [MEETING] })),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(async () => undefined),
    sessions: vi.fn(async () => ({ items: [session16()] })),
    createNext: vi.fn(),
    updateSession: vi.fn(async (_e, _m, id, b) => ({ ...session16(), id, date: b.date, content: b.content, version: b.expectedVersion + 1 })),
    removeSession: vi.fn(async () => undefined),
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

describe("定例 Meeting demo transport", () => {
  it("keeps meetings per event, copies the latest session and checks versions", async () => {
    const api = createTeireiApi(createApiClient({ baseUrl: "http://demo", fetchImpl: createDemoFetch() }));
    const [m] = (await api.list("evt_1")).items;
    expect(m).toMatchObject({ title: "全体定例", latestSession: { number: 16 } });
    expect((await api.list("evt_2")).items).toEqual([]);
    const next = await api.createNext("evt_1", m!.id, {});
    expect(next).toMatchObject({ number: 17, date: "2026-12-07" });
    expect(next.content.carriedHomework.map((h) => h.text)).toContain("前夜祭の会場候補を 3 つ出す");
    await expect(api.updateSession("evt_1", m!.id, next.id, { date: next.date, content: next.content, expectedVersion: 9 })).rejects.toMatchObject({ status: 409 });
    expect((await api.updateSession("evt_1", m!.id, next.id, { date: "2026-12-08", content: next.content, expectedVersion: 1 })).version).toBe(2);
    const created = await api.create("evt_2", { ...settings, firstNumber: 3, firstDate: "2026-12-07" });
    expect(created.session.number).toBe(3);
    await expect(api.create("evt_2", { ...settings, title: "", firstNumber: 0, firstDate: "x" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("TeireiScreen", () => {
  beforeEach(() => useCurrentEventStore.getState().setEventId("evt_1"));
  afterEach(() => {
    useCurrentEventStore.getState().setEventId(null);
    vi.useRealTimers();
  });

  it("asks to pick an event when none is selected", async () => {
    useCurrentEventStore.getState().setEventId(null);
    const api = fakeApi();
    mount(api);
    expect(await screen.findByTestId("fe2-teirei-no-event")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-teirei-create")).toBeDisabled();
    expect(api.list).not.toHaveBeenCalled();
  });

  it("shows a skeleton while loading, then the empty state", async () => {
    let resolve: (v: teirei.ListMeetingsResponse) => void = () => {};
    mount(fakeApi({ list: () => new Promise((r) => { resolve = r; }) }));
    expect(screen.getByTestId("fe2-teirei-skeleton")).toBeInTheDocument();
    act(() => resolve({ items: [] }));
    expect(await screen.findByTestId("fe2-teirei-empty")).toBeInTheDocument();
  });

  it("opens the latest session with the copied agenda and creates the next one optimistically", async () => {
    let finish: (s: teirei.MeetingSession) => void = () => {};
    const api = fakeApi({ createNext: vi.fn(() => new Promise<teirei.MeetingSession>((r) => { finish = r; })) });
    mount(api);
    expect(await screen.findByTestId("fe2-teirei-session-title")).toHaveTextContent("第16回");
    expect(screen.getByDisplayValue("連絡事項")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("fe2-teirei-next"));
    // サーバの返事を待たずに第17回が開き、前回の宿題が「確認」に入っている。
    expect(await screen.findByText("第17回")).toBeInTheDocument();
    expect(api.createNext).toHaveBeenCalledWith("evt_1", "tmtg_1", {});
    fireEvent.click(screen.getByRole("tab", { name: /宿題/ }));
    expect(screen.getByTestId("fe2-teirei-carried")).toHaveTextContent("会場の見積もり");
    const s = session16();
    await act(async () => finish({ ...s, id: "tses_17", number: 17, date: "2026-12-07", content: teirei.nextSessionContent(s) }));
    await waitFor(() => expect(screen.getByTestId("fe2-teirei-session-select")).toBeInTheDocument());
  });

  it("autosaves edits with the session's version", async () => {
    const api = fakeApi();
    mount(api);
    await screen.findByTestId("fe2-teirei-session-title");
    fireEvent.click(screen.getByTestId("fe2-teirei-item-add-sec_notice"));
    expect(screen.getByTestId("fe2-teirei-save-status")).toHaveTextContent("編集中");
    await waitFor(() => expect(api.updateSession).toHaveBeenCalled(), { timeout: 2000 });
    const [, , id, body] = (api.updateSession as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(id).toBe("tses_16");
    expect(body.expectedVersion).toBe(1);
    expect(body.content.sections.find((x: teirei.AgendaSection) => x.id === "sec_notice").items).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("fe2-teirei-save-status")).toHaveTextContent("保存済み"));
  });

  it("rolls the draft back and shows an error when saving fails", async () => {
    const api = fakeApi({ updateSession: vi.fn(async () => { throw new Error("boom"); }) });
    mount(api);
    await screen.findByTestId("fe2-teirei-session-title");
    fireEvent.click(screen.getByTestId("fe2-teirei-item-add-sec_notice"));
    await waitFor(() => expect(screen.getByTestId("fe2-teirei-save-status")).toHaveTextContent("保存できませんでした"), { timeout: 2000 });
    expect(screen.getByTestId("fe2-teirei-section-sec_notice").querySelectorAll("li")).toHaveLength(0);
  });

  it("disables writes for a viewer but still lets them present", async () => {
    mount(fakeApi(), VIEWER);
    await screen.findByTestId("fe2-teirei-session-title");
    expect(screen.getByTestId("fe2-teirei-create")).toBeDisabled();
    expect(screen.getByTestId("fe2-teirei-next")).toBeDisabled();
    expect(screen.getByTestId("fe2-teirei-section-add")).toBeDisabled();
    expect(screen.queryByTestId("fe2-teirei-meeting-edit")).toBeNull();
    expect(screen.getByTestId("fe2-teirei-present-open")).toBeEnabled();
  });

  it("presents the session page by page", async () => {
    mount(fakeApi());
    await screen.findByTestId("fe2-teirei-session-title");
    fireEvent.click(screen.getByTestId("fe2-teirei-present-open"));
    expect(await screen.findByTestId("fe2-teirei-present-slide")).toHaveTextContent("第16回 全体定例");
    fireEvent.click(screen.getByTestId("fe2-teirei-present-next"));
    expect(screen.getByTestId("fe2-teirei-present-slide")).toHaveTextContent("アジェンダ");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("fe2-teirei-present-slide")).toHaveTextContent("新メンバー紹介");
    expect(screen.getByTestId("fe2-teirei-present-page")).toHaveTextContent("3 /");
  });
});
