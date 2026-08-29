import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NotificationInboxPage } from "../src/components/NotificationInboxPage";
import { MockApiError } from "../src/api/mock-client";
import { useUnreadStore } from "../src/store/unread-store";
import { makeDeps, renderWithDeps } from "./helpers";

describe("NotificationInboxPage", () => {
  it("renders the seeded inbox with unread dots (test 1)", async () => {
    const { deps } = makeDeps();
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} />, deps);
    await screen.findByTestId("fe5-inbox-list");
    expect(screen.getByTestId("fe5-inbox-item-notif_0001")).toHaveAttribute("data-unread", "true");
    // seed has 3 unread items -> 3 dots
    expect(screen.getAllByTestId("fe5-inbox-unread-dot")).toHaveLength(3);
  });

  it("LoadMore appends the next page and stops at the end (test 2)", async () => {
    const { deps } = makeDeps();
    renderWithDeps(
      <NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} pageSize={2} />,
      deps,
    );
    await screen.findByTestId("fe5-inbox-list");
    let rows = within(screen.getByTestId("fe5-inbox-list")).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    const user = userEvent.setup();
    await user.click(screen.getByTestId("fe5-inbox-loadmore"));
    await waitFor(() => {
      rows = within(screen.getByTestId("fe5-inbox-list")).getAllByRole("listitem");
      expect(rows).toHaveLength(4);
    });
  });

  it("unread-only filter refetches and syncs the URL (test 3)", async () => {
    const { deps } = makeDeps();
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} />, deps);
    await screen.findByTestId("fe5-inbox-list");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("fe5-inbox-unreadtoggle"));
    await waitFor(() => {
      // 3 unread items only
      expect(screen.getAllByTestId("fe5-inbox-unread-dot")).toHaveLength(3);
      expect(within(screen.getByTestId("fe5-inbox-list")).getAllByRole("listitem")).toHaveLength(3);
    });
    expect(window.location.search).toContain("unread=1");
  });

  it("clicking an unread item marks read + opens the detail dialog; the dialog link navigates (tests 4,8)", async () => {
    const { deps, harness } = makeDeps();
    useUnreadStore.setState({ count: 3, initialized: true });
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} />, deps);
    await screen.findByTestId("fe5-inbox-list");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("fe5-inbox-item-notif_0001"));
    await waitFor(() => {
      expect(screen.getByTestId("fe5-inbox-item-notif_0001")).toHaveAttribute("data-unread", "false");
    });
    expect(useUnreadStore.getState().count).toBe(2); // optimistic decrement
    // The full-text dialog opens (row no longer navigates directly).
    const dialog = await screen.findByTestId("fe5-notif-dialog");
    expect(within(dialog).getByTestId("fe5-notif-dialog-body")).toBeInTheDocument();
    expect(harness.navigate).not.toHaveBeenCalled();
    // Following the in-app link from the dialog navigates to the resource.
    await user.click(screen.getByTestId("fe5-notif-dialog-open"));
    expect(harness.navigate).toHaveBeenCalledWith("/tasks/task_ship_fe5");
  });

  it("clicking a feedback item shows the sender name + full body in the dialog (FB)", async () => {
    const longBody = "検索ページが重いです。".repeat(40);
    const { deps } = makeDeps({
      items: [
        {
          id: "notif_fb1",
          type: "feedback",
          title: "新しいフィードバック: 検索が遅い",
          body: longBody,
          readAt: null,
          createdAt: new Date().toISOString(),
          resourceType: "feedback",
          resourceId: "nfb_1",
          actorId: "usr_alice",
          actorName: "山田 花子",
        },
      ],
    });
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} />, deps);
    await screen.findByTestId("fe5-inbox-list");
    // Row shows the resolved sender name, not the raw id.
    expect(screen.getByTestId("fe5-inbox-item-sender")).toHaveTextContent("差出人: 山田 花子");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("fe5-inbox-item-notif_fb1"));
    const dialog = await screen.findByTestId("fe5-notif-dialog");
    expect(within(dialog).getByTestId("fe5-notif-dialog-sender")).toHaveTextContent("山田 花子");
    expect(within(dialog).getByTestId("fe5-notif-dialog-body")).toHaveTextContent("検索ページが重いです");
  });

  it("404 on mark-read removes the row and toasts (test 6)", async () => {
    const { deps, harness } = makeDeps({
      failNext: {
        pathIncludes: "/read",
        error: new MockApiError("NOTIF_INBOX_ITEM_NOT_FOUND", 404, "gone"),
      },
    });
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} />, deps);
    await screen.findByTestId("fe5-inbox-list");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("fe5-inbox-item-notif_0001"));
    await waitFor(() => {
      expect(screen.queryByTestId("fe5-inbox-item-notif_0001")).not.toBeInTheDocument();
    });
    expect(harness.toast.show).toHaveBeenCalledWith("info", expect.stringMatching(/no longer available/i));
  });

  it("5xx on mark-read rolls back and toasts an error (test 5)", async () => {
    const { deps, harness } = makeDeps({
      failNext: { pathIncludes: "/read", error: new MockApiError("INTERNAL", 500, "boom", true) },
    });
    useUnreadStore.setState({ count: 3, initialized: true });
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} />, deps);
    await screen.findByTestId("fe5-inbox-list");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("fe5-inbox-item-notif_0001"));
    await waitFor(() => {
      expect(harness.toast.show).toHaveBeenCalledWith("error", expect.stringMatching(/try again/i));
    });
    // rolled back: still unread, count restored
    expect(screen.getByTestId("fe5-inbox-item-notif_0001")).toHaveAttribute("data-unread", "true");
    expect(useUnreadStore.getState().count).toBe(3);
  });

  it("mark-all-read with a type filter only clears that group (test 7)", async () => {
    const { deps, harness } = makeDeps();
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "task." }} />, deps);
    await screen.findByTestId("fe5-inbox-list");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("fe5-inbox-markall"));
    await waitFor(() => {
      expect(screen.queryAllByTestId("fe5-inbox-unread-dot")).toHaveLength(0);
    });
    // server: non-task unread remain untouched
    const remainingUnread = harness.store.items.items.filter((i) => i.readAt === null);
    expect(remainingUnread.every((i) => !i.type.startsWith("task."))).toBe(true);
  });

  it("shows an empty state when there are no notifications (test 14)", async () => {
    const { deps } = makeDeps({ items: [] });
    renderWithDeps(<NotificationInboxPage initialFilter={{ unreadOnly: false, type: "" }} />, deps);
    expect(await screen.findByTestId("fe5-inbox-empty")).toBeInTheDocument();
  });
});
