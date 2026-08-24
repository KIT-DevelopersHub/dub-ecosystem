import { describe, it, expect, beforeEach } from "vitest";
import {
  PREFS_VERSION,
  applyPrefsToFilter,
  clearPrefs,
  defaultZoom,
  filterToPrefs,
  loadPrefs,
  parsePrefs,
  prefsScope,
  savePrefs,
  serializePrefs,
  type GanttViewPrefs,
} from "../src/domain/view-prefs";
import { emptyFilter, type TaskFilterState } from "../src/domain/task-query";

const EVENT = "evt_1";
const USER = "usr_a";

/** Minimal in-memory Storage stand-in (jsdom localStorage also works, but this keeps the unit pure). */
class MemStore {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  get size() {
    return this.m.size;
  }
}

let store: MemStore;
beforeEach(() => {
  store = new MemStore();
});

const fullPrefs: GanttViewPrefs = {
  zoom: "day",
  status: ["todo", "done"],
  includeArchived: true,
  teamId: "team_ops",
  assigneeId: "usr_z",
};

describe("view-prefs — serialize/parse round-trip", () => {
  it("round-trips a full prefs object", () => {
    expect(parsePrefs(serializePrefs(fullPrefs))).toEqual(fullPrefs);
  });

  it("stamps the schema version", () => {
    expect(JSON.parse(serializePrefs(fullPrefs)).v).toBe(PREFS_VERSION);
  });

  it("returns null for absent / garbage / stale-version blobs", () => {
    expect(parsePrefs(null)).toBeNull();
    expect(parsePrefs("not json")).toBeNull();
    expect(parsePrefs(JSON.stringify({ v: 999, zoom: "day" }))).toBeNull();
  });

  it("drops unknown zoom/status values defensively", () => {
    const raw = JSON.stringify({ v: PREFS_VERSION, zoom: "century", status: ["todo", "bogus"], includeArchived: true });
    const p = parsePrefs(raw)!;
    expect(p.zoom).toBe(defaultZoom()); // unknown zoom -> default
    expect(p.status).toEqual(["todo"]); // bogus status filtered out
    expect(p.includeArchived).toBe(true);
  });
});

describe("view-prefs — storage scoping by user + event", () => {
  it("save then load restores the same prefs for the same user+event", () => {
    savePrefs(USER, EVENT, fullPrefs, store);
    expect(loadPrefs(USER, EVENT, store)).toEqual(fullPrefs);
  });

  it("is isolated per user and per event (no cross-read)", () => {
    savePrefs(USER, EVENT, fullPrefs, store);
    expect(loadPrefs("usr_other", EVENT, store)).toBeNull();
    expect(loadPrefs(USER, "evt_other", store)).toBeNull();
  });

  it("anonymous scope is stable and distinct from a real user", () => {
    expect(prefsScope(null, EVENT)).toBe(prefsScope(undefined, EVENT));
    expect(prefsScope(null, EVENT)).not.toBe(prefsScope(USER, EVENT));
  });

  it("clearPrefs removes the saved view (reset)", () => {
    savePrefs(USER, EVENT, fullPrefs, store);
    clearPrefs(USER, EVENT, store);
    expect(loadPrefs(USER, EVENT, store)).toBeNull();
  });

  it("survives a disabled/absent store without throwing", () => {
    expect(() => savePrefs(USER, EVENT, fullPrefs, null)).not.toThrow();
    expect(loadPrefs(USER, EVENT, null)).toBeNull();
  });
});

describe("view-prefs — filter <-> prefs bridge", () => {
  it("applyPrefsToFilter overlays persisted knobs, keeps eventId", () => {
    const base = emptyFilter(EVENT);
    const merged = applyPrefsToFilter(base, fullPrefs);
    expect(merged.eventId).toBe(EVENT);
    expect(merged.status).toEqual(["todo", "done"]);
    expect(merged.includeArchived).toBe(true);
    expect(merged.teamId).toBe("team_ops");
    expect(merged.assigneeId).toBe("usr_z");
  });

  it("applyPrefsToFilter with null prefs is a no-op", () => {
    const base = emptyFilter(EVENT);
    expect(applyPrefsToFilter(base, null)).toBe(base);
  });

  it("filterToPrefs extracts the persistable knobs + zoom", () => {
    const filter: TaskFilterState = {
      eventId: EVENT,
      status: ["in_progress"],
      includeArchived: false,
      teamId: "team_content",
    };
    expect(filterToPrefs(filter, "month")).toEqual({
      zoom: "month",
      status: ["in_progress"],
      includeArchived: false,
      teamId: "team_content",
    });
  });

  it("filter -> prefs -> save -> load -> filter is a stable round-trip", () => {
    const filter: TaskFilterState = {
      eventId: EVENT,
      status: ["blocked"],
      includeArchived: true,
      teamId: "team_ops",
    };
    savePrefs(USER, EVENT, filterToPrefs(filter, "day"), store);
    const restored = applyPrefsToFilter(emptyFilter(EVENT), loadPrefs(USER, EVENT, store));
    expect(restored.status).toEqual(["blocked"]);
    expect(restored.includeArchived).toBe(true);
    expect(restored.teamId).toBe("team_ops");
  });
});
