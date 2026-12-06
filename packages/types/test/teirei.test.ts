import { describe, expect, it } from "vitest";
import { teirei } from "../src";

const doc = (date: string, kind: teirei.DocKind): teirei.MeetingDoc => ({
  meetingId: "m1", date, kind, fileId: `f_${date}_${kind}`, name: "x", origin: "template", createdBy: "u", createdAt: "x",
});

describe("teirei", () => {
  it("builds the paths", () => {
    expect(teirei.teireiPath()).toBe("/meetings/teirei");
    expect(teirei.docPath("mtg 1", "2026-12-07", "slides")).toBe("/meetings/teirei/mtg%201/docs/2026-12-07/slides");
    expect(teirei.settingsPath("mtg_1")).toBe("/meetings/teirei/mtg_1/settings");
  });

  it("reads a Drive file id from Docs / Slides / Drive URLs or a bare id", () => {
    const id = "1g4uu79RGjxW0loVATtNmAp7uPHKlQNlP8C5z9EM4DbU";
    expect(teirei.parseDriveFileId(`https://docs.google.com/presentation/d/${id}/edit#slide=id.p`)).toBe(id);
    expect(teirei.parseDriveFileId(`https://docs.google.com/document/d/${id}/edit`)).toBe(id);
    expect(teirei.parseDriveFileId(`https://drive.google.com/drive/folders/${id}`)).toBe(id);
    expect(teirei.parseDriveFileId(`https://drive.google.com/open?id=${id}`)).toBe(id);
    expect(teirei.parseDriveFileId(` ${id} `)).toBe(id);
    expect(teirei.parseDriveFileId("https://example.com/d/abcdefghijkl")).toBeNull();
    expect(teirei.parseDriveFileId("not a url")).toBeNull();
  });

  it("builds embed / open URLs per kind", () => {
    expect(teirei.embedUrl("minutes", "abc")).toBe("https://docs.google.com/document/d/abc/preview");
    expect(teirei.embedUrl("slides", "abc")).toContain("/presentation/d/abc/embed");
    expect(teirei.openUrl("slides", "abc")).toBe("https://docs.google.com/presentation/d/abc/edit");
  });

  it("finds the previous occurrence's file of the same kind", () => {
    const occ = (date: string, slides: boolean): teirei.TeireiOccurrence => ({ date, startsAt: "", minutes: null, slides: slides ? doc(date, "slides") : null });
    const list = [occ("2026-12-07", false), occ("2026-11-30", true), occ("2026-11-23", true)];
    expect(teirei.previousDoc(list, "2026-12-07", "slides")?.date).toBe("2026-11-30");
    expect(teirei.previousDoc(list, "2026-11-23", "slides")).toBeNull();
    expect(teirei.previousDoc(list, "2026-12-07", "minutes")).toBeNull();
  });

  it("labels the schedule in JST", () => {
    expect(teirei.scheduleLabel({ recurrence: "weekly", startsAt: "2026-11-30T11:05:00Z" })).toBe("毎週 月曜 20:05");
    expect(teirei.docName("全体定例", "2026-12-07", "minutes")).toBe("全体定例 議事録 2026-12-07");
    expect(teirei.formatDate("2026-11-30")).toBe("2026/11/30 (月)");
  });
});
