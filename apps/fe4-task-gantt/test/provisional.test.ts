import { describe, it, expect } from "vitest";
import type { common } from "@dub/types";
import {
  provisionalTaskId,
  isProvisionalId,
  buildProvisionalTask,
  buildProvisionalRow,
  buildProvisionalDeps,
} from "../src/domain/provisional";
import type { TaskDraft } from "../src/components/TaskCreateModal";

const EVENT = "evt_x" as common.EventId;

const draft = (over: Partial<TaskDraft> = {}): TaskDraft => ({
  title: "会場の最終確認",
  status: "todo",
  priority: "medium",
  assigneeId: null,
  teamId: null,
  dueAt: null,
  parentTaskId: null,
  dependsOnIds: [],
  ...over,
});

describe("provisional ids", () => {
  it("mints unique temp ids recognised by isProvisionalId", () => {
    const a = provisionalTaskId();
    const b = provisionalTaskId();
    expect(a).not.toBe(b);
    expect(isProvisionalId(a)).toBe(true);
    expect(isProvisionalId("task_real" as common.TaskId)).toBe(false);
  });
});

describe("buildProvisionalTask", () => {
  it("carries the draft fields with sane defaults", () => {
    const t = buildProvisionalTask("temp_1" as common.TaskId, EVENT, draft({ status: "in_progress", priority: "high" }));
    expect(t).toMatchObject({
      id: "temp_1",
      eventId: EVENT,
      title: "会場の最終確認",
      status: "in_progress",
      priority: "high",
      origin: "internal",
      archivedAt: null,
      version: 1,
    });
  });
});

describe("buildProvisionalRow", () => {
  it("anchors the bar to [dueAt - durationByPriority, dueAt] like gantt-service", () => {
    const t = buildProvisionalTask("temp_1" as common.TaskId, EVENT, draft({ priority: "medium", dueAt: "2026-08-20T00:00:00.000Z" as common.ISODateTime }));
    const row = buildProvisionalRow(t, null);
    expect(row.endsAt).toBe("2026-08-20T00:00:00.000Z");
    // medium = 3 days back
    expect(row.startsAt).toBe("2026-08-17T00:00:00.000Z");
    expect(row.progressPercent).toBe(0);
  });

  it("urgent duration is 1 day, done shows 100% progress", () => {
    const t = buildProvisionalTask("temp_2" as common.TaskId, EVENT, draft({ priority: "urgent", status: "done", dueAt: "2026-08-20T00:00:00.000Z" as common.ISODateTime }));
    const row = buildProvisionalRow(t, null);
    expect(row.startsAt).toBe("2026-08-19T00:00:00.000Z");
    expect(row.progressPercent).toBe(100);
  });

  it("leaves the bar null when there is no dueAt (server CPM-derives it)", () => {
    const t = buildProvisionalTask("temp_3" as common.TaskId, EVENT, draft());
    const row = buildProvisionalRow(t, "temp_parent" as common.TaskId);
    expect(row.startsAt).toBeNull();
    expect(row.endsAt).toBeNull();
    expect(row.parentTaskId).toBe("temp_parent");
  });
});

describe("buildProvisionalDeps", () => {
  it("draws predecessor lines into the new task", () => {
    const deps = buildProvisionalDeps("temp_new" as common.TaskId, ["t1", "t2"] as common.TaskId[], null);
    expect(deps).toHaveLength(2);
    expect(deps[0]).toMatchObject({ fromTaskId: "t1", toTaskId: "temp_new", type: "FS", lagDays: 0 });
    expect(deps[1]).toMatchObject({ fromTaskId: "t2", toTaskId: "temp_new" });
  });

  it("adds an outgoing line when the new task is a predecessor of a target", () => {
    const deps = buildProvisionalDeps("temp_new" as common.TaskId, [] as common.TaskId[], "t9" as common.TaskId);
    expect(deps).toHaveLength(1);
    expect(deps[0]).toMatchObject({ fromTaskId: "temp_new", toTaskId: "t9" });
  });
});
