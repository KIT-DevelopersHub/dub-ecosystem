// Slack bot のテスト。demo transport が /chat/slack-bots の契約に応答すること (REAL api-client 経由) と、
// 画面のスケルトン・空表示・権限の出し分け・作成の楽観反映・今送るの結果表示。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@dub/ui";
import type { identity, slackBot } from "@dub/types";
import { describe, expect, it, vi } from "vitest";
import { editorPermissions, FakeAuthProvider, viewerPermissions } from "../../auth/test-support.tsx";
import { createApiClient } from "../../lib/api-client.tsx";
import { createDemoFetch } from "../../lib/demo-seed.tsx";
import { createSlackBotApi, SlackBotApiProvider, type SlackBotApi } from "./SlackBotProvider.tsx";
import { SlackBotScreen } from "./SlackBotScreen.tsx";

const EDITOR = editorPermissions("slackbot", []);
const VIEWER = viewerPermissions("slackbot", []);

const BOT: slackBot.SlackBot = {
  id: "sbot_1", name: "新歓告知ボット", channelId: "C0ANN", channelName: "announce", eventId: "evt_1", message: "{イベント名} の募集中",
  version: 1, lastSentAt: null, lastSendError: null, createdBy: "usr_1", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
};

function fakeApi(items: slackBot.SlackBot[], over: Partial<SlackBotApi> = {}): SlackBotApi {
  return {
    list: vi.fn(async () => ({ items, configured: true })),
    channels: vi.fn(async () => ({ items: [{ id: "C0ANN", name: "announce", isPrivate: false, isMember: true }] })),
    events: vi.fn(async () => ({ items: [{ id: "evt_1", title: "新入生勧誘イベント" }], nextCursor: null }) as never),
    create: vi.fn(async (b) => ({ ...BOT, ...b, id: "sbot_new" })),
    update: vi.fn(async (id, { expectedVersion, ...b }) => ({ ...BOT, ...b, id, version: expectedVersion + 1 })),
    remove: vi.fn(async () => undefined),
    send: vi.fn(async (id) => ({ ok: true as const, bot: { ...BOT, id, lastSentAt: "2026-12-02T01:00:00Z" }, slackTs: "1.1" })),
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
  it("lists, creates, edits with a version check, sends, and records a private-channel failure", async () => {
    const api = createSlackBotApi(createApiClient({ baseUrl: "http://demo", fetchImpl: createDemoFetch() }));
    const first = await api.list();
    expect(first.configured).toBe(true);
    const created = await api.create({ name: "告知", channelId: "C0DEMOANN", channelName: "announce", eventId: null, message: "こんにちは" });
    expect((await api.list()).items[0]!.id).toBe(created.id);
    await expect(api.update(created.id, { ...created, expectedVersion: 9 })).rejects.toMatchObject({ status: 409 });
    expect((await api.update(created.id, { ...created, message: "更新", expectedVersion: 1 })).version).toBe(2);
    expect((await api.send(created.id)).ok).toBe(true);
    const secret = await api.create({ name: "秘密", channelId: "G0DEMOSEC", channelName: "secret", eventId: null, message: "x" });
    const failed = await api.send(secret.id);
    expect(failed.ok).toBe(false);
    await expect(api.create({ name: "", channelId: "x", channelName: "", eventId: null, message: "" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("SlackBotScreen", () => {
  it("shows a skeleton while loading, then the empty state", async () => {
    let resolve: (v: slackBot.ListSlackBotsResponse) => void = () => {};
    mount(fakeApi([], { list: () => new Promise((r) => { resolve = r; }) }));
    expect(screen.getByTestId("fe2-slackbot-skeleton")).toBeInTheDocument();
    resolve({ items: [], configured: true });
    expect(await screen.findByText("ボットがありません")).toBeInTheDocument();
  });

  it("shows the linked event title and sends now", async () => {
    const api = fakeApi([BOT]);
    mount(api);
    expect(await screen.findByText("新入生勧誘イベント")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("fe2-slackbot-send-sbot_1"));
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("sbot_1"));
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

  it("creates a bot optimistically from the drawer", async () => {
    let finish: (b: slackBot.SlackBot) => void = () => {};
    const api = fakeApi([], { create: vi.fn(() => new Promise<slackBot.SlackBot>((r) => { finish = r; })) });
    mount(api);
    await screen.findByText("ボットがありません");
    fireEvent.click(screen.getByTestId("fe2-slackbot-create"));
    fireEvent.change(screen.getByTestId("fe2-slackbot-name"), { target: { value: "告知ボット" } });
    // 送信先の一覧を読み込んだら選べる。ここでは ID の直接入力の代わりに一覧の候補を選ぶ。
    await waitFor(() => expect(api.channels).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("fe2-slackbot-channel-trigger"));
    fireEvent.click(await screen.findByRole("option", { name: /#announce/ }));
    fireEvent.change(screen.getByTestId("fe2-slackbot-message"), { target: { value: "お知らせです" } });
    fireEvent.click(screen.getByTestId("fe2-slackbot-save"));
    expect(await screen.findByText("告知ボット")).toBeInTheDocument();
    expect(api.create).toHaveBeenCalledWith({ name: "告知ボット", channelId: "C0ANN", channelName: "announce", eventId: null, message: "お知らせです" });
    finish({ ...BOT, id: "sbot_new", name: "告知ボット", eventId: null, message: "お知らせです" });
  });
});
