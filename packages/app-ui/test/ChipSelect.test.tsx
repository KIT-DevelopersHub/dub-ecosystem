// @vitest-environment jsdom
import { useState } from "react";
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChipSelect, type ChipSelectOption } from "../src/index";

const OPTIONS: ChipSelectOption[] = [
  { value: "all", label: "全体" },
  { value: "role:lead", label: "統括" },
  { value: "person:hana", label: "花子" },
];

function Harness({ initial }: { initial: string[] }) {
  const [value, setValue] = useState(initial);
  return <ChipSelect value={value} onChange={setValue} options={OPTIONS} testId="cs" aria-label="対象" />;
}

const chips = () => screen.queryAllByTestId("cs-chip").map((c) => c.getAttribute("data-value"));

describe("ChipSelect", () => {
  it("every × is named 「外す」 with the chip's own name as its description (a target name never sits in its label)", () => {
    render(<Harness initial={["all", "person:hana"]} />);
    const removes = screen.getAllByRole("button", { name: "外す" });
    expect(removes).toHaveLength(2);
    expect(removes.map((b) => b.getAttribute("data-chip-remove"))).toEqual(["all", "person:hana"]);
    expect(removes[0]).toHaveAccessibleDescription("全体");
    expect(removes[1]).toHaveAccessibleDescription(/花子/);
  });

  it("after × hands focus back, the list still opens and Enter adds (the blur timer is cancelled)", async () => {
    render(<Harness initial={["all", "role:lead"]} />);
    await userEvent.click(screen.getByTestId("cs")); // typing in the field, then reaching for a chip ×
    // The × is named 「外す」 only (no target name in it); the chip it sits in says which one.
    await userEvent.click(within(screen.getAllByTestId("cs-chip")[0]!).getByRole("button", { name: "外す" }));
    expect(chips()).toEqual(["role:lead"]);
    expect(screen.getByTestId("cs")).toHaveFocus();
    // Longer than the 120ms blur delay: a real person never types faster than that.
    await new Promise((r) => setTimeout(r, 200));
    await userEvent.keyboard("花");
    expect(within(screen.getByRole("listbox")).getByRole("option", { name: /花子/ })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(chips()).toEqual(["role:lead", "person:hana"]);
  });
});
