// Slack bot のテスト。demo transport が /chat/slack-bots の契約に応答すること (REAL api-client 経由) と、
// 画面のイベント未選択・スケルトン・空表示・権限の出し分け・作成の楽観反映 (イベントはヘッダーの選択から)・今送るの結果表示。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import type { identity, slackBot } from "@dub/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCurrentEventStore } from "@dub/fe3-event-action";
import { editorPermissions, FakeAuthProvider, viewerPermissions } from "../../auth/test-support.tsx";
import { createApiClient } from "../../lib/api-client.tsx";
import { createDemoFetch } from "../../lib/demo-seed.tsx";
import { createSlackBotApi, SlackBotApiProvider, type SlackBotApi } from "./SlackBotProvider.tsx";
import { SlackBotScreen } from "./SlackBotScreen.tsx";

const EDITOR = editorPermissions("slackbot", []);
const VIEWER = viewerPermissions("slackbot", []);

const BOT: slackBot.SlackBot = {
  id: "sbot_1", eventId: "evt_1", name: "新歓告知ボット", channelId: "C0ANN", channelName: "announce", message: "{イベント名} の募集中",
  version: 1, lastSentAt: null, lastSendError: null, createdBy: "usr_1", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
};

function fakeApi(items: slackBot.SlackBot[], over: Partial<SlackBotApi> = {}): SlackBotApi {
  return {
    list: vi.fn(async () => ({ items, configured: true })),
    channels: vi.fn(async () => ({ items: [{ id: "C0ANN", name: "announce", isPrivate: false, isMember: true }] })),
    create: vi.fn(async (eventId, b) => ({ ...BOT, ...b, eventId, id: "sbot_new" })),
    update: vi.fn(async (_e, id, { expectedVersion, ...b }) => ({ ...BOT, ...b, id, version: expectedVersion + 1 })),
    remove: vi.fn(async () => undefined),
    send: vi.fn(async (_e, id) => ({ ok: true as const, bot: { ...BOT, id, lastSentAt: "2026-12-02T01:00:00Z" }, slackTs: "1.1" })),
    ...over,
  };
}

function mount(api: SlackBotApi, permissions: readonly identity.PermissionKey[] = EDITOR) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <FakeAuthProvider permissions={[...permissions]}>
          <SlackBotApiProvider value={api}><SlackBotScreen /></SlackBotApiProvider>
        </FakeAuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("Slack bot demo transport", () => {
  it("keeps bots per event, creates, edits with a version check, sends, and records a private-channel failure", async () => {
    const api = createSlackBotApi(createApiClient({ baseUrl: "http://demo", fetchImpl: createDemoFetch() }));
    expect((await api.list("evt_1")).items.map((b) => b.id)).toEqual(["sbot_demo_1"]);
    expect((await api.list("evt_2")).items).toEqual([]);
    const created = await api.create("evt_2", { name: "告知", channelId: "C0DEMOANN", channelName: "announce", message: "こんにちは" });
    expect(created.eventId).toBe("evt_2");
    expect((await api.list("evt_2")).items[0]!.id).toBe(created.id);
    await expect(api.update("evt_1", created.id, { ...created, expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(api.update("evt_2", created.id, { ...created, expectedVersion: 9 })).rejects.toMatchObject({ status: 409 });
    expect((await api.update("evt_2", created.id, { ...created, message: "更新", expectedVersion: 1 })).version).toBe(2);
    expect((await api.send("evt_2", created.id)).ok).toBe(true);
    const secret = await api.create("evt_2", { name: "秘密", channelId: "G0DEMOSEC", channelName: "secret", message: "x" });
    expect((await api.send("evt_2", secret.id)).ok).toBe(false);
    await expect(api.create("evt_2", { name: "", channelId: "x", channelName: "", message: "" })).rejects.toMatchObject({ status: 400 });
    expect((await api.channels()).items.length).toBeGreaterThan(0);
  });
});

describe("SlackBotScreen", () => {
  beforeEach(() => useCurrentEventStore.getState().setEventId("evt_1"));
  afterEach(() => useCurrentEventStore.getState().setEventId(null));

  it("asks to pick an event when none is selected (no event picker of its own)", async () => {
    useCurrentEventStore.getState().setEventId(null);
    const api = fakeApi([BOT]);
    mount(api);
    expect(await screen.findByTestId("fe2-slackbot-no-event")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-slackbot-create")).toBeDisabled();
    expect(api.list).not.toHaveBeenCalled();
  });

  it("shows a skeleton while loading, then the empty state", async () => {
    let resolve: (v: slackBot.ListSlackBotsResponse) => void = () => {};
    mount(fakeApi([], { list: () => new Promise((r) => { resolve = r; }) }));
    expect(screen.getByTestId("fe2-slackbot-skeleton")).toBeInTheDocument();
    resolve({ items: [], configured: true });
    expect(await screen.findByText("ボットがありません")).toBeInTheDocument();
  });

  it("lists the current event's bots and sends now", async () => {
    const api = fakeApi([BOT]);
    mount(api);
    expect(await screen.findByText("新歓告知ボット")).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith("evt_1");
    fireEvent.click(screen.getByTestId("fe2-slackbot-send-sbot_1"));
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("evt_1", "sbot_1"));
    expect(await screen.findByText(/最後に送った日時/)).toBeInTheDocument();
  });

  it("disables create/edit/send for a viewer", async () => {
    mount(fakeApi([BOT]), VIEWER);
    expect(await screen.findByTestId("fe2-slackbot-send-sbot_1")).toBeDisabled();
    expect(screen.getByTestId("fe2-slackbot-create")).toBeDisabled();
    expect(screen.queryByTestId("fe2-slackbot-edit-sbot_1")).toBeNull();
  });

  it("warns and blocks sending when Slack is not configured", async () => {
    mount(fakeApi([BOT], { list: vi.fn(async () => ({ items: [BOT], configured: false })) }));
    expect(await screen.findByTestId("fe2-slackbot-not-configured")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-slackbot-send-sbot_1")).toBeDisabled();
  });

  it("creates a bot in the current event optimistically from the drawer (no event field)", async () => {
    let finish: (b: slackBot.SlackBot) => void = () => {};
    const api = fakeApi([], { create: vi.fn(() => new Promise<slackBot.SlackBot>((r) => { finish = r; })) });
    mount(api);
    await screen.findByText("ボットがありません");
    fireEvent.click(screen.getByTestId("fe2-slackbot-create"));
    expect(screen.queryByTestId("fe2-slackbot-event")).toBeNull();
    fireEvent.change(screen.getByTestId("fe2-slackbot-name"), { target: { value: "告知ボット" } });
    // 送信先の一覧を読み込んだら選べる。ここでは ID の直接入力の代わりに一覧の候補を選ぶ。
    await waitFor(() => expect(api.channels).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("fe2-slackbot-channel-trigger"));
    fireEvent.click(await screen.findByRole("option", { name: /#announce/ }));
    fireEvent.change(screen.getByTestId("fe2-slackbot-message"), { target: { value: "お知らせです" } });
    fireEvent.click(screen.getByTestId("fe2-slackbot-save"));
    expect(await screen.findByText("告知ボット")).toBeInTheDocument();
    expect(api.create).toHaveBeenCalledWith("evt_1", { name: "告知ボット", channelId: "C0ANN", channelName: "announce", message: "お知らせです" });
    finish({ ...BOT, id: "sbot_new", name: "告知ボット", message: "お知らせです" });
  });
});
