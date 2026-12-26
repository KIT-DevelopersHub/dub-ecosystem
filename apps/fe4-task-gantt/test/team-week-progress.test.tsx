// T-1234: チームの今週の達成率の帯。対象 0 件は「対象なし」(0% にしない)、データなしは何も出さない。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { goal } from "@dub/types";
import { TeamWeekProgress } from "../src/components/TeamWeekProgress";

const data: goal.WeekProgressResponse = {
  weekStart: "2026-12-21",
  weekEnd: "2026-12-27",
  teams: [
    { teamId: "team_a", name: "開発", color: null, dueTotal: 8, dueDone: 6, percent: 75 },
    { teamId: "team_b", name: "運営", color: null, dueTotal: 0, dueDone: 0, percent: null },
  ],
};

describe("TeamWeekProgress", () => {
  it("shows done/total and percent for teams that have tasks due this week", () => {
    render(<TeamWeekProgress data={data} teamId={undefined} />);
    expect(screen.getByText(/今週（12\/21〜12\/27）/)).toBeTruthy();
    expect(screen.getByTestId("fe4-week-team_a").textContent).toContain("6/8 ＝ 75%");
    expect(screen.queryByTestId("fe4-week-team_b")).toBeNull();
  });

  it("shows only the selected team, and 対象なし (not 0%) when it has nothing due", () => {
    render(<TeamWeekProgress data={data} teamId="team_b" />);
    expect(screen.getByTestId("fe4-week-team_b").textContent).toContain("対象なし");
    expect(screen.queryByTestId("fe4-week-team_a")).toBeNull();
  });

  it("renders nothing without data", () => {
    const { container } = render(<TeamWeekProgress data={undefined} teamId={undefined} />);
    expect(container.firstChild).toBeNull();
  });
});
