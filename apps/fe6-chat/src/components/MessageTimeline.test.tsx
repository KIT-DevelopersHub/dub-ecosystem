import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Message } from "../api/contract";
import { MessageTimeline } from "./MessageTimeline";

const ME = "usr_me";

function msg(over: Partial<Message> = {}): Message {
  return {
    id: "msg_a",
    channelId: "chn",
    authorId: "usr_other",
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

const base = {
  pending: [],
  currentUserId: ME as never,
  canModerate: false,
  lastReadMessageId: null,
  hasOlder: false,
};

describe("MessageTimeline loading/empty states (FE1 §5)", () => {
  it("renders a skeleton (not empty) while loading", () => {
    render(<MessageTimeline {...base} messages={[]} loading />);
    expect(screen.getByTestId("fe6-timeline-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("fe6-timeline-empty")).toBeNull();
  });

  it("renders a guiding empty state when there are no messages and not loading", () => {
    render(<MessageTimeline {...base} messages={[]} loading={false} channelName="general" />);
    expect(screen.getByTestId("fe6-timeline-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("fe6-timeline-skeleton")).toBeNull();
  });

  it("renders messages (neither skeleton nor empty) once loaded with data", () => {
    render(<MessageTimeline {...base} messages={[msg()]} loading={false} />);
    expect(screen.queryByTestId("fe6-timeline-skeleton")).toBeNull();
    expect(screen.queryByTestId("fe6-timeline-empty")).toBeNull();
    expect(screen.getByText("hello")).toBeInTheDocument();
  });
});
