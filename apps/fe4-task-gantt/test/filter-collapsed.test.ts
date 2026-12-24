import { describe, it, expect, beforeEach } from "vitest";
import { loadFilterCollapsed, saveFilterCollapsed } from "../src/domain/filter-collapsed";

describe("filter-collapsed pref", () => {
  beforeEach(() => globalThis.localStorage?.clear());

  it("defaults to open", () => {
    expect(loadFilterCollapsed("gantt")).toBe(false);
    expect(loadFilterCollapsed("mytasks")).toBe(false);
  });

  it("persists per screen and can be reopened", () => {
    saveFilterCollapsed("gantt", true);
    expect(loadFilterCollapsed("gantt")).toBe(true);
    expect(loadFilterCollapsed("mytasks")).toBe(false);
    saveFilterCollapsed("gantt", false);
    expect(loadFilterCollapsed("gantt")).toBe(false);
  });
});
