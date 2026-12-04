import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Message } from "../api/contract";
import { MessageItem } from "./MessageItem";

const ME = "usr_me";
const OTHER = "usr_other";
function msg(over: Partial<Message> = {}): Message {
  return {
    id: "msg_a",
    channelId: "chn",
    authorId: OTHER,
    body: "hello",
    threadRootId: null,
    replyCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    version: 1,
    createdAt: "2026-08-09T01:00:00Z",
    ...over,
  };
}

describe("MessageItem authorization UI", () => {
  it("shows edit + delete to the author", () => {
    render(<MessageItem message={msg({ authorId: ME })} currentUserId={ME} canModerate={false} />);
    expect(screen.getByTestId("fe6-timeline-edit")).toBeInTheDocument();
    expect(screen.getByTestId("fe6-timeline-delete")).toBeInTheDocument();
  });

  it("hides both from a non-author non-moderator", () => {
    render(<MessageItem message={msg()} currentUserId={ME} canModerate={false} />);
    expect(screen.queryByTestId("fe6-timeline-edit")).toBeNull();
    expect(screen.queryByTestId("fe6-timeline-delete")).toBeNull();
  });

  it("lets a moderator delete but never edit others' messages", () => {
    render(<MessageItem message={msg()} currentUserId={ME} canModerate={true} />);
    expect(screen.queryByTestId("fe6-timeline-edit")).toBeNull();
    expect(screen.getByTestId("fe6-timeline-delete")).toBeInTheDocument();
  });

  it("renders a redacted tombstone for deleted messages", () => {
    render(<MessageItem message={msg({ deletedAt: "2026-08-09T02:00:00Z", body: "" })} currentUserId={ME} canModerate={true} />);
    expect(screen.getByTestId("fe6-timeline-deleted")).toBeInTheDocument();
    expect(screen.queryByTestId("fe6-timeline-body")).toBeNull();
    expect(screen.queryByTestId("fe6-timeline-delete")).toBeNull();
  });

  it("renders a system post (authorId null) as システム without crashing", () => {
    // chat-service `kind: "system"` posts carry authorId: null. A null author once
    // reached <Avatar name={null}> → initials(null).trim() → crashed the whole screen.
    render(<MessageItem message={msg({ authorId: null, body: "Channel #general created." })} currentUserId={ME} canModerate={false} />);
    expect(screen.getByText("システム")).toBeInTheDocument();
    expect(screen.getByTestId("fe6-timeline-body")).toHaveTextContent("Channel #general created.");
    // a system post is not authored by the viewer → no edit/delete affordances
    expect(screen.queryByTestId("fe6-timeline-edit")).toBeNull();
  });

  it("shows the (編集済み) marker next to the timestamp only when editedAt is set", () => {
    const { rerender } = render(<MessageItem message={msg()} currentUserId={ME} canModerate={false} />);
    expect(screen.queryByTestId("fe6-timeline-edited-tag")).toBeNull();
    rerender(<MessageItem message={msg({ editedAt: "2026-08-09T02:00:00Z" })} currentUserId={ME} canModerate={false} />);
    expect(screen.getByTestId("fe6-timeline-edited-tag")).toHaveTextContent("(編集済み)");
    // grouped (compact) rows carry it inline after the body
    rerender(<MessageItem message={msg({ editedAt: "2026-08-09T02:00:00Z" })} currentUserId={ME} canModerate={false} grouped />);
    expect(screen.getByTestId("fe6-timeline-edited-tag")).toBeInTheDocument();
  });

  it("renders a mention with the resolved display name", () => {
    render(
      <MessageItem
        message={msg({ body: `hi <@${ME}>` })}
        currentUserId={ME}
        canModerate={false}
        resolveUser={(id) => (id === ME ? { id: ME, displayName: "Me", avatarUrl: null } : undefined)}
      />,
    );
    expect(screen.getByText("@Me")).toBeInTheDocument();
  });
});

describe("MessageItem inline edit", () => {
  const mine = () => msg({ authorId: ME, body: "hello" });

  it("opens prefilled from the hover menu; Enter saves the trimmed body and closes", async () => {
    const user = userEvent.setup();
    const onSubmitEdit = vi.fn(async () => undefined);
    const onEditEnd = vi.fn();
    render(<MessageItem message={mine()} currentUserId={ME} canModerate={false} onSubmitEdit={onSubmitEdit} onEditEnd={onEditEnd} />);
    await user.click(screen.getByTestId("fe6-timeline-edit"));
    const input = screen.getByTestId("fe6-timeline-edit-input") as HTMLTextAreaElement;
    expect(input.value).toBe("hello");
    expect(screen.queryByTestId("fe6-timeline-body")).toBeNull(); // body replaced by the editor
    await user.type(input, " world  ");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "msg_a" }), "hello world"));
    await waitFor(() => expect(screen.queryByTestId("fe6-timeline-edit-box")).toBeNull());
    expect(onEditEnd).toHaveBeenCalledTimes(1);
  });

  it("Shift+Enter inserts a newline instead of saving; Escape cancels without saving", async () => {
    const user = userEvent.setup();
    const onSubmitEdit = vi.fn();
    render(<MessageItem message={mine()} currentUserId={ME} canModerate={false} onSubmitEdit={onSubmitEdit} />);
    await user.click(screen.getByTestId("fe6-timeline-edit"));
    const input = screen.getByTestId("fe6-timeline-edit-input");
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId("fe6-timeline-edit-box")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(screen.queryByTestId("fe6-timeline-edit-box")).toBeNull();
    expect(screen.getByTestId("fe6-timeline-body")).toHaveTextContent("hello");
  });

  it("refuses to save an empty body (button disabled, Enter is a no-op, editor stays open)", async () => {
    const user = userEvent.setup();
    const onSubmitEdit = vi.fn();
    render(<MessageItem message={mine()} currentUserId={ME} canModerate={false} onSubmitEdit={onSubmitEdit} />);
    await user.click(screen.getByTestId("fe6-timeline-edit"));
    const input = screen.getByTestId("fe6-timeline-edit-input");
    await user.clear(input);
    await user.type(input, "   ");
    expect(screen.getByTestId("fe6-timeline-edit-save")).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId("fe6-timeline-edit-box")).toBeInTheDocument();
  });

  it("an unchanged body closes without a request; IME-confirm Enter never saves", async () => {
    const user = userEvent.setup();
    const onSubmitEdit = vi.fn();
    render(<MessageItem message={mine()} currentUserId={ME} canModerate={false} onSubmitEdit={onSubmitEdit} />);
    await user.click(screen.getByTestId("fe6-timeline-edit"));
    const input = screen.getByTestId("fe6-timeline-edit-input");
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
    expect(screen.getByTestId("fe6-timeline-edit-box")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(screen.queryByTestId("fe6-timeline-edit-box")).toBeNull();
  });

  it("keeps the editor + draft open when the save fails (caller rethrows)", async () => {
    const user = userEvent.setup();
    const onSubmitEdit = vi.fn(async () => {
      throw new Error("boom");
    });
    render(<MessageItem message={mine()} currentUserId={ME} canModerate={false} onSubmitEdit={onSubmitEdit} />);
    await user.click(screen.getByTestId("fe6-timeline-edit"));
    const input = screen.getByTestId("fe6-timeline-edit-input") as HTMLTextAreaElement;
    await user.type(input, "!");
    await user.click(screen.getByTestId("fe6-timeline-edit-save"));
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalled());
    expect(screen.getByTestId("fe6-timeline-edit-box")).toBeInTheDocument();
    expect(input.value).toBe("hello!");
  });

  it("editRequested (ArrowUp shortcut) opens the editor for the author only; onEditEnd fires on close", () => {
    const onEditEnd = vi.fn();
    const { rerender } = render(<MessageItem message={mine()} currentUserId={ME} canModerate={false} onEditEnd={onEditEnd} />);
    expect(screen.queryByTestId("fe6-timeline-edit-box")).toBeNull();
    rerender(<MessageItem message={mine()} currentUserId={ME} canModerate={false} onEditEnd={onEditEnd} editRequested />);
    expect(screen.getByTestId("fe6-timeline-edit-box")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("fe6-timeline-edit-cancel"));
    expect(screen.queryByTestId("fe6-timeline-edit-box")).toBeNull();
    expect(onEditEnd).toHaveBeenCalledTimes(1);
    // not mine -> the request is ignored (no editor, no affordance)
    render(<MessageItem message={msg()} currentUserId={ME} canModerate editRequested />);
    expect(screen.queryByTestId("fe6-timeline-edit-box")).toBeNull();
  });
});
