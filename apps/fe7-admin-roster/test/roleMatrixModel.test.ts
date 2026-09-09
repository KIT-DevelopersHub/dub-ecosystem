import { describe, it, expect } from "vitest";
import { identity } from "@dub/types";
import { buildRoleMatrixRows, permRows, operationLabel } from "../src/lib/roleMatrixModel";

const catalog = [...identity.PERMISSION_CATALOG];

describe("buildRoleMatrixRows — rows = app-grouped permission items (columns are roles at render time)", () => {
  it("emits a group heading row followed by that group's permission leaves", () => {
    const rows = buildRoleMatrixRows(catalog);
    // first row is a group heading (a launcher app), not a perm
    expect(rows[0]!.kind).toBe("group");
    // there is at least one group per launcher domain + the trailing 共通 group
    const groups = rows.filter((r) => r.kind === "group");
    expect(groups.some((g) => g.kind === "group" && g.id === "event")).toBe(true);
    expect(groups.some((g) => g.kind === "group" && g.isCommon)).toBe(true);
  });

  it("flattens EVERY catalog key into exactly one perm row (MECE, nothing vanishes)", () => {
    const leaves = permRows(catalog);
    const seen = new Map<string, number>();
    for (const r of leaves) seen.set(r.cell.key, (seen.get(r.cell.key) ?? 0) + 1);
    for (const e of catalog) expect(seen.get(e.key)).toBe(1);
    let total = 0;
    for (const c of seen.values()) total += c;
    expect(total).toBe(catalog.length);
  });

  it("each perm row carries its operation tier and belongs to a preceding group", () => {
    const rows = buildRoleMatrixRows(catalog);
    let currentGroup: string | null = null;
    for (const row of rows) {
      if (row.kind === "group") currentGroup = row.id;
      else {
        expect(row.groupId).toBe(currentGroup);
        expect(["view", "edit", "manage"]).toContain(row.operation);
      }
    }
  });

  it("operationLabel maps tiers to the Japanese operation names", () => {
    expect(operationLabel("view")).toBe("閲覧");
    expect(operationLabel("edit")).toBe("編集・作成");
    expect(operationLabel("manage")).toBe("管理");
  });
});
