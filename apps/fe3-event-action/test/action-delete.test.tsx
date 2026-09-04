import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders, setAuth, resetAuth } from "./util";
import { createMockEventApi } from "../src/api/mockData";
import { ActionBoard } from "../src/components/ActionBoard";
import type { common } from "@dub/types";

beforeEach(() => resetAuth());
afterEach(() => resetAuth());

async function setup() {
  setAuth(["event:read", "event:write"]);
  const api = createMockEventApi({ events: 1, actionsPerEvent: 2 });
  const events = await api.listEvents({});
  const eventId = events.items[0]!.id as common.EventId;
  const archiveSpy = vi.spyOn(api, "archiveAction");
  renderWithProviders(<ActionBoard eventId={eventId} canWrite />, { api });
  await screen.findByText("アクション 1");
  return { api, eventId, archiveSpy };
}

describe("ActionBoard — immediate delete (confirm-gated, no undo)", () => {
  it("confirming the delete removes the row and commits the DELETE right away", async () => {
    const { archiveSpy } = await setup();

    // open the delete confirm on the first action, then confirm
    await userEvent.click(screen.getAllByLabelText("アクションを削除")[0]!);
    await userEvent.click(await screen.findByText("削除する"));

    // row is gone immediately and the server DELETE is issued (no undo affordance)
    await waitFor(() => expect(screen.queryByText("アクション 1")).toBeNull());
    expect(archiveSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("元に戻す")).toBeNull();
  });

  it("cancelling the confirm keeps the row and issues no DELETE", async () => {
    const { archiveSpy } = await setup();

    await userEvent.click(screen.getAllByLabelText("アクションを削除")[0]!);
    await userEvent.click(await screen.findByText("キャンセル"));

    expect(screen.getByText("アクション 1")).toBeInTheDocument();
    expect(archiveSpy).not.toHaveBeenCalled();
  });
});
