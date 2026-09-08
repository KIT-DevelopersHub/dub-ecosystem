import { describe, it, expect } from "vitest";
import { identity } from "@dub/types";
import {
  buildMatrix,
  classifyKey,
  toggleMatrixKey,
  isKeyOn,
  rowCounts,
  OPERATION_COLUMNS,
} from "../src/lib/permissionMatrixModel";

const catalog = [...identity.PERMISSION_CATALOG];

describe("classifyKey — every catalog key lands in exactly one operation column", () => {
  it("classifies each key into view / edit / manage (total, no vanish)", () => {
    for (const e of catalog) {
      const col = classifyKey(e.key);
      expect(["view", "edit", "manage"]).toContain(col);
    }
  });

  it("maps known verbs to the expected column", () => {
    expect(classifyKey("app:events:view")).toBe("view");
    expect(classifyKey("app:events:edit")).toBe("edit");
    expect(classifyKey("event:read")).toBe("view");
    expect(classifyKey("event:write")).toBe("edit");
    expect(classifyKey("event:admin")).toBe("manage");
    expect(classifyKey("task:delete")).toBe("manage");
    expect(classifyKey("mail:read_all")).toBe("manage");
    expect(classifyKey("chat:create")).toBe("edit");
    expect(classifyKey("chat:moderate")).toBe("manage");
    expect(classifyKey("notif:inbox:self")).toBe("view");
    expect(classifyKey("notif:broadcast_publish")).toBe("edit");
    expect(classifyKey("infra:deploy")).toBe("manage");
    expect(classifyKey("github:sync")).toBe("edit");
  });
});

describe("buildMatrix — MECE placement of every key into (row, column) cells", () => {
  it("places every catalog key (incl. app:*) in exactly one cell", () => {
    const rows = buildMatrix(catalog);
    const seen = new Map<string, number>();
    for (const row of rows) {
      for (const col of OPERATION_COLUMNS) {
        for (const cell of row.cells[col.id]) seen.set(cell.key, (seen.get(cell.key) ?? 0) + 1);
      }
    }
    for (const e of catalog) expect(seen.get(e.key)).toBe(1);
    // no stray keys beyond the catalog
    let total = 0;
    for (const c of seen.values()) total += c;
    expect(total).toBe(catalog.length);
  });

  it("renders N/A (empty cells) where an app has no key for an operation (usage/drive 管理)", () => {
    const rows = buildMatrix(catalog);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get("usage")!.cells.manage.length).toBe(0);
    expect(byId.get("drive")!.cells.manage.length).toBe(0);
    // every app row always has at least a 閲覧 and 編集 key (app-access pair)
    for (const r of rows.filter((r) => !r.isCommon)) {
      expect(r.cells.view.length).toBeGreaterThan(0);
      expect(r.cells.edit.length).toBeGreaterThan(0);
    }
  });
});

describe("toggleMatrixKey — app-access edit⇒view invariant preserved", () => {
  const rows = buildMatrix(catalog);
  const eventRow = rows.find((r) => r.id === "event")!;
  const viewCell = eventRow.cells.view.find((c) => c.key === "app:events:view")!;
  const editCell = eventRow.cells.edit.find((c) => c.key === "app:events:edit")!;
  const capWrite = eventRow.cells.edit.find((c) => c.key === "event:write")!;

  it("enabling 編集 co-adds 閲覧", () => {
    expect(toggleMatrixKey([], editCell)).toEqual(["app:events:edit", "app:events:view"].sort());
  });
  it("disabling 閲覧 clears 編集 too", () => {
    expect(toggleMatrixKey(["app:events:edit", "app:events:view"], viewCell)).toEqual([]);
  });
  it("disabling 編集 keeps 閲覧", () => {
    expect(toggleMatrixKey(["app:events:edit", "app:events:view"], editCell)).toEqual(["app:events:view"]);
  });
  it("capability key toggles independently", () => {
    expect(toggleMatrixKey(["event:read"], capWrite)).toEqual(["event:read", "event:write"].sort());
  });
  it("isKeyOn reflects edit⇒view (view on when only edit-level set)", () => {
    expect(isKeyOn(["app:events:view"], viewCell)).toBe(true);
    expect(isKeyOn(["app:events:view"], editCell)).toBe(false);
    expect(isKeyOn(["app:events:edit", "app:events:view"], editCell)).toBe(true);
  });
});

describe("rowCounts", () => {
  it("counts grantable keys and how many are on", () => {
    const rows = buildMatrix(catalog);
    const mail = rows.find((r) => r.id === "mail")!;
    // app:mail:view/edit (2) + mail:read/send/read_all/admin (4) = 6
    expect(rowCounts(mail, []).total).toBe(6);
    expect(rowCounts(mail, ["mail:read"]).on).toBe(1);
  });
});
