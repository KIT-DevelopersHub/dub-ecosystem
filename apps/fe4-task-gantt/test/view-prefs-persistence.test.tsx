import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { task, team, identity } from "@dub/types";
import { App } from "../src/App";
import { MockApiClient } from "../src/api/mock-client";
import { loadPrefs } from "../src/domain/view-prefs";

const EVENT = "evt_persist";
const USER_A = "usr_a";
const USER_B = "usr_b";
const PERMS: identity.PermissionKey[] = ["task:read", "task:write", "task:delete"];

const TEAMS: team.Team[] = [
  { id: "team_ops", key: "ops", name: "運営", color: "#3358e8" },
  { id: "team_content", key: "content", name: "コンテンツ", color: "#27ae60" },
];

const mk = (id: string, status: task.TaskStatus, teamId: string | null): task.Task => ({
  id, eventId: EVENT, title: id, description: null, status,
  priority: "medium", assigneeId: "usr_a", teamId, dueAt: "2026-08-15T00:00:00Z", origin: "internal",
  archivedAt: null, createdAt: "2026-08-01T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z", version: 1,
});

function seedClient(): MockApiClient {
  return new MockApiClient({
    teams: TEAMS,
    tasks: [mk("t1", "done", "team_ops"), mk("t2", "todo", "team_content")],
  });
}

const renderFor = (userId: string | null) =>
  render(<App client={seedClient()} eventId={EVENT} permissions={PERMS} currentUserId={userId} />);

beforeEach(() => {
  try {
    globalThis.localStorage?.clear();
  } catch {
    /* ignore */
  }
});

describe("gantt view preferences — persist & restore per user", () => {
  it("restores granularity (zoom) after a remount (revisit)", async () => {
    const first = renderFor(USER_A);
    // default granularity is 週(week)
    expect(await screen.findByTestId("fe4-gantt-zoom-month")).toHaveAttribute("aria-selected", "false");
    // switch to 月(month)
    fireEvent.click(screen.getByTestId("fe4-gantt-zoom-month"));
    expect(screen.getByTestId("fe4-gantt-zoom-month")).toHaveAttribute("aria-selected", "true");
    // it hit storage
    await waitFor(() => expect(loadPrefs(USER_A, EVENT)?.zoom).toBe("month"));
    first.unmount();

    // revisit → month is remembered
    renderFor(USER_A);
    await waitFor(() =>
      expect(screen.getByTestId("fe4-gantt-zoom-month")).toHaveAttribute("aria-selected", "true"),
    );
  });

  it("restores the status filter after a remount", async () => {
    const first = renderFor(USER_A);
    await screen.findByTestId("fe4-gantt-zoom-week");
    fireEvent.click(screen.getByTestId("fe4-filter-status-done"));
    await waitFor(() => expect(loadPrefs(USER_A, EVENT)?.status).toEqual(["done"]));
    first.unmount();

    renderFor(USER_A);
    await waitFor(() =>
      expect(screen.getByTestId("fe4-filter-status-done")).toHaveAttribute("aria-pressed", "true"),
    );
    expect(screen.getByTestId("fe4-filter-count")).toHaveTextContent("1");
  });

  it("restores the team selection after a remount", async () => {
    const first = renderFor(USER_A);
    await screen.findByTestId("fe4-team-team_ops");
    fireEvent.click(screen.getByTestId("fe4-team-team_ops"));
    await waitFor(() => expect(loadPrefs(USER_A, EVENT)?.teamId).toBe("team_ops"));
    first.unmount();

    renderFor(USER_A);
    await waitFor(() =>
      expect(screen.getByTestId("fe4-team-team_ops")).toHaveAttribute("aria-selected", "true"),
    );
  });

  it("keeps each user's view isolated (A's month does not leak to B)", async () => {
    const first = renderFor(USER_A);
    fireEvent.click(await screen.findByTestId("fe4-gantt-zoom-month"));
    await waitFor(() => expect(loadPrefs(USER_A, EVENT)?.zoom).toBe("month"));
    first.unmount();

    // user B has no saved prefs → defaults (week)
    renderFor(USER_B);
    await waitFor(() =>
      expect(screen.getByTestId("fe4-gantt-zoom-week")).toHaveAttribute("aria-selected", "true"),
    );
    expect(screen.getByTestId("fe4-gantt-zoom-month")).toHaveAttribute("aria-selected", "false");
    expect(loadPrefs(USER_B, EVENT)).toBeNull();
  });

  it("reset clears the saved view and returns to defaults", async () => {
    const first = renderFor(USER_A);
    fireEvent.click(await screen.findByTestId("fe4-gantt-zoom-month"));
    fireEvent.click(screen.getByTestId("fe4-filter-status-done"));
    await waitFor(() => expect(loadPrefs(USER_A, EVENT)?.status).toEqual(["done"]));

    // reset control is visible because the view deviates from defaults
    fireEvent.click(screen.getByTestId("fe4-viewprefs-reset"));
    await waitFor(() =>
      expect(screen.getByTestId("fe4-gantt-zoom-week")).toHaveAttribute("aria-selected", "true"),
    );
    expect(loadPrefs(USER_A, EVENT)).toBeNull();
    first.unmount();

    // revisit stays at defaults
    renderFor(USER_A);
    await waitFor(() =>
      expect(screen.getByTestId("fe4-gantt-zoom-week")).toHaveAttribute("aria-selected", "true"),
    );
    expect(screen.queryByTestId("fe4-viewprefs-reset")).toBeNull();
  });
});
