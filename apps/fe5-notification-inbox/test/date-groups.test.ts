import { describe, expect, it } from "vitest";
import { dateGroupOf, groupByDate } from "../src/lib/date-groups";
import type { InboxItem } from "../src/contracts/notification-api";

// Anchor "now" at a fixed LOCAL noon (Thu 2026-08-20) so offsets stay on the
// intended calendar day regardless of the runner's timezone.
const NOW = new Date(2026, 7, 20, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 86_400_000;
const at = (msAgo: number): string => new Date(NOW - msAgo).toISOString();

function item(id: string, msAgo: number): InboxItem {
  return {
    id,
    type: "system",
    title: id,
    body: "",
    readAt: null,
    createdAt: at(msAgo),
    resourceType: null,
    resourceId: null,
  } as InboxItem;
}

describe("dateGroupOf", () => {
  it("buckets by local calendar day", () => {
    expect(dateGroupOf(at(2 * HOUR), NOW)).toBe("今日");
    expect(dateGroupOf(at(26 * HOUR), NOW)).toBe("昨日"); // ~10:00 the day before
    expect(dateGroupOf(at(2 * DAY), NOW)).toBe("今週"); // Tue, same Mon-week
    expect(dateGroupOf(at(10 * DAY), NOW)).toBe("それ以前");
  });
  it("treats invalid timestamps as それ以前", () => {
    expect(dateGroupOf("not-a-date", NOW)).toBe("それ以前");
  });
});

describe("groupByDate", () => {
  it("orders sections 今日→昨日→今週→それ以前 and omits empties", () => {
    const items = [item("a", 1 * HOUR), item("b", 26 * HOUR), item("c", 10 * DAY)];
    const groups = groupByDate(items, NOW);
    expect(groups.map((g) => g.label)).toEqual(["今日", "昨日", "それ以前"]);
  });
  it("preserves incoming order within a section", () => {
    const items = [item("a", 1 * HOUR), item("b", 2 * HOUR), item("c", 3 * HOUR)];
    const [today] = groupByDate(items, NOW);
    expect(today?.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
});
