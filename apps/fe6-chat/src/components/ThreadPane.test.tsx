import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ToastProvider } from "@dub/ui";
import { ChatRuntimeProvider, type ChatRuntime } from "../context";
import { MockChatClient } from "../api/mock-client";
import { ChatApiError } from "../api/client";
import { MockRealtimeClient } from "../realtime/mock-client";
import { demoSeed, ME } from "../dev/seed";
import { ThreadPane } from "./ThreadPane";

const GENERAL = "chn_general00000000000000000";
const ROOT_ID = "msg_00060_root00000000000000"; // seed thread root (by MISAKI) with 3 replies
const MY_REPLY_ID = "msg_00062000000000000000000x"; // seed reply by ME

function setup() {
  const api = new MockChatClient(demoSeed());
  const runtime: ChatRuntime = { api, currentUserId: ME, can: () => true, createRealtimeClient: () => new MockRealtimeClient() };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ToastProvider>
      <ChatRuntimeProvider value={runtime}>{children}</ChatRuntimeProvider>
    </ToastProvider>
  );
  return { api, wrapper };
}

async function renderPane(onSubmitRootEdit = vi.fn()) {
  const { api, wrapper } = setup();
  const root = (await api.listMessages({ channelId: GENERAL })).items.find((m) => m.id === ROOT_ID)!;
  render(
    <ThreadPane channelId={GENERAL} root={root} currentUserId={ME} canModerate={false} onSubmitRootEdit={onSubmitRootEdit} onClose={() => undefined} />,
    { wrapper },
  );
  await waitFor(() => expect(screen.getAllByTestId("fe6-timeline-message").length).toBe(4)); // root + 3 replies
  return { api, root };
}

const rowFor = (id: string) => screen.getAllByTestId("fe6-timeline-message").find((el) => el.getAttribute("data-message-id") === id)!;

describe("ThreadPane reply editing", () => {
  it("only my reply shows 編集; saving an edit updates the reply and shows (編集済み)", async () => {
    const user = userEvent.setup();
    const { api } = await renderPane();
    const theirs = rowFor(screen.getAllByTestId("fe6-timeline-message")[1]!.getAttribute("data-message-id")!);
    expect(theirs.getAttribute("data-message-id")).not.toBe(MY_REPLY_ID);
    expect(within(theirs).queryByTestId("fe6-timeline-edit")).toBeNull();

    const mine = rowFor(MY_REPLY_ID);
    await user.click(within(mine).getByTestId("fe6-timeline-edit"));
    const input = within(mine).getByTestId("fe6-timeline-edit-input");
    await user.clear(input);
    await user.type(input, "B案に一票（編集後）");
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(within(rowFor(MY_REPLY_ID)).getByTestId("fe6-timeline-body")).toHaveTextContent("B案に一票（編集後）"));
    expect(within(rowFor(MY_REPLY_ID)).getByTestId("fe6-timeline-edited-tag")).toBeInTheDocument();
    // persisted in the (mock) server with a bumped version
    const page = await api.listMessages({ channelId: GENERAL, threadRootId: ROOT_ID });
    const saved = page.items.find((m) => m.id === MY_REPLY_ID)!;
    expect(saved.body).toBe("B案に一票（編集後）");
    expect(saved.version).toBe(2);
    expect(saved.authorId).toBe(ME);
  });

  it("ArrowUp in the empty thread composer opens the editor on my latest reply", async () => {
    await renderPane();
    const composer = screen.getByTestId("fe6-composer-input");
    fireEvent.keyDown(composer, { key: "ArrowUp" });
    expect(within(rowFor(MY_REPLY_ID)).getByTestId("fe6-timeline-edit-box")).toBeInTheDocument();
    // the root (not mine) stays read-only
    expect(within(rowFor(ROOT_ID)).queryByTestId("fe6-timeline-edit-box")).toBeNull();
  });

  it("a failed reply edit keeps the editor open and surfaces a toast", async () => {
    const user = userEvent.setup();
    const { api } = await renderPane();
    const mine = rowFor(MY_REPLY_ID);
    await user.click(within(mine).getByTestId("fe6-timeline-edit"));
    const input = within(mine).getByTestId("fe6-timeline-edit-input");
    await user.type(input, "!");
    api.nextError = new ChatApiError(409, { error: { code: "CHAT_VERSION_CONFLICT", message: "version conflict", retryable: false } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByText("返信を編集できませんでした")).toBeInTheDocument());
    expect(within(rowFor(MY_REPLY_ID)).getByTestId("fe6-timeline-edit-box")).toBeInTheDocument();
  });
});
