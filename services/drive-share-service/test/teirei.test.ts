// 定例 Meeting (src/teirei-service.ts): カレンダーの繰り返しの定例だけを回ごとに一覧し、議事録・資料を
// Drive に作る (前の回 / テンプレート / 空)・URL で紐付ける・外す・テンプレート設定。mock の Drive と
// in-memory のミーティングで確かめ、HTTP は app:teirei:* の門まで (calendar:meetings_view は要らない・T-1232)。
import { describe, expect, it } from "vitest";
import { teirei } from "@dub/types";
import type { identity } from "@dub/types";
import { createApp } from "../src/app";
import { createMockDocsClient, type DocFile } from "../src/docs-client";
import type { RoleGrantsService } from "../src/role-grants-service";
import { createInMemoryTeireiStore, createTeireiService } from "../src/teirei-service";
import { buildMeetings, fakeRoster, memAuthzHolding, stubGoogleAccount } from "./helpers";

const EDITOR = { userId: "usr_admin", editor: true };
const NOW = "2026-12-02T03:00:00.000Z"; // 水 12:00 JST
const TPL_DOC = "tpl_minutes_0000001";
const TPL_SLIDES = "tpl_slides_0000001";
const FOLDER = "folder_teirei_00001";
const MINE_DOC = "mine_doc_000000001";

function seedFiles(): Map<string, DocFile> {
  return new Map<string, DocFile>([
    [TPL_DOC, { id: TPL_DOC, name: "議事録テンプレート", mimeType: teirei.DOC_MIME.minutes }],
    [TPL_SLIDES, { id: TPL_SLIDES, name: "資料テンプレート", mimeType: teirei.DOC_MIME.slides }],
    [FOLDER, { id: FOLDER, name: "定例", mimeType: teirei.FOLDER_MIME }],
    [MINE_DOC, { id: MINE_DOC, name: "第16回 議事録", mimeType: teirei.DOC_MIME.minutes }],
  ]);
}

async function setup() {
  const roster = fakeRoster({ role_dev: ["dev@example.com"], role_other: ["other@example.com"] }, { role_dev: "開発", role_other: "他" });
  const { service: meetings } = buildMeetings({ roster, now: () => NOW });
  const weekly = await meetings.create("usr_admin", { title: "全体定例", targetId: "role_dev", startsAt: "2026-11-02T11:05:00.000Z", durationMinutes: 60, recurrence: "weekly" });
  await meetings.create("usr_admin", { title: "単発", targetId: "role_dev", startsAt: "2026-12-10T11:00:00.000Z", durationMinutes: 60, recurrence: "none" });
  const files = seedFiles();
  const applied: Array<[string, string, string]> = [];
  const roleGrants = { apply: async (fileId: string, _u: string, roleId: string, role: string) => (applied.push([fileId, roleId, role]), {}) } as unknown as RoleGrantsService;
  const svc = createTeireiService({
    store: createInMemoryTeireiStore(),
    meetings: async () => meetings,
    docs: async () => createMockDocsClient(files),
    roleGrants,
    roster,
    orgId: "org_devhub",
    now: () => NOW,
    log: () => undefined,
  });
  return { svc, weekly, files, applied };
}

describe("TeireiService", () => {
  it("lists only recurring meetings with their occurrences (newest first)", async () => {
    const { svc, weekly } = await setup();
    const res = await svc.list(EDITOR);
    expect(res.items.map((m) => m.title)).toEqual(["全体定例"]);
    const m = res.items[0]!;
    expect(m.id).toBe(weekly.id);
    expect(m.occurrences[0]!.date > m.occurrences[1]!.date).toBe(true);
    expect(m.occurrences.map((o) => o.date)).toContain("2026-11-30");
    expect(m.occurrences.every((o) => o.minutes === null && o.slides === null)).toBe(true);
  });

  it("never puts invitee addresses of a role-targeted meeting in the list response (T-1232)", async () => {
    const { svc } = await setup();
    for (const viewer of [EDITOR, { userId: "usr:dev@example.com", editor: false }, { userId: "usr:other@example.com", editor: false }]) {
      const json = JSON.stringify(await svc.list(viewer));
      expect(json).not.toContain("dev@example.com");
      expect(json).not.toContain("other@example.com");
    }
  });

  it("hides meetUrl / htmlLink of a role-targeted meeting from a member outside the target (T-1232)", async () => {
    const { svc } = await setup();
    const editor = (await svc.list(EDITOR)).items[0]!;
    expect(editor.meetUrl).toMatch(/^https:\/\/meet\.google\.com\//);
    expect(editor.htmlLink).toBeTruthy();
    const inTarget = (await svc.list({ userId: "usr:dev@example.com", editor: false })).items[0]!;
    expect(inTarget.meetUrl).toBe(editor.meetUrl);
    expect(inTarget.htmlLink).toBe(editor.htmlLink);
    const outside = (await svc.list({ userId: "usr:other@example.com", editor: false })).items[0]!;
    expect(outside.title).toBe("全体定例");
    expect(outside.targetName).toBe("開発");
    expect(outside.meetUrl).toBeNull();
    expect(outside.htmlLink).toBeNull();
    const stranger = (await svc.list({ userId: "usr_unknown", editor: false })).items[0]!;
    expect(stranger.meetUrl).toBeNull();
    expect(stranger.htmlLink).toBeNull();
  });

  it("creates from a template inside the folder, shares with the target role, then copies the previous one", async () => {
    const { svc, weekly, files, applied } = await setup();
    await expect(svc.create(weekly.id, "2026-11-30", "slides", { from: "template" }, "usr_admin")).rejects.toMatchObject({ status: 400 });
    await svc.updateSettings(weekly.id, { minutesTemplate: "", slidesTemplate: `https://docs.google.com/presentation/d/${TPL_SLIDES}/edit`, folder: `https://drive.google.com/drive/folders/${FOLDER}` }, "usr_admin");
    const first = await svc.create(weekly.id, "2026-11-30", "slides", { from: "template" }, "usr_admin");
    expect(first.doc).toMatchObject({ date: "2026-11-30", kind: "slides", origin: "template", name: "全体定例 資料 2026-11-30" });
    expect(files.get(first.doc.fileId)?.mimeType).toBe(teirei.DOC_MIME.slides);
    expect(first.sharedRoles).toEqual(["開発"]);
    expect(applied).toEqual([[first.doc.fileId, "role_dev", "writer"]]);

    const next = await svc.create(weekly.id, "2026-12-07", "slides", { from: "previous" }, "usr_admin");
    expect(next.doc.origin).toBe("previous");
    expect(next.doc.fileId).not.toBe(first.doc.fileId);
    await expect(svc.create(weekly.id, "2026-12-07", "slides", { from: "blank" }, "usr_admin")).rejects.toMatchObject({ status: 409 });
    await expect(svc.create(weekly.id, "2026-11-23", "minutes", { from: "previous" }, "usr_admin")).rejects.toMatchObject({ status: 400 });
    // 定例の曜日でない日は回ではない。
    await expect(svc.create(weekly.id, "2026-12-08", "minutes", { from: "blank" }, "usr_admin")).rejects.toMatchObject({ status: 400 });

    const listed = (await svc.list(EDITOR)).items[0]!;
    expect(listed.settings).toEqual({ minutesTemplateId: null, slidesTemplateId: TPL_SLIDES, folderId: FOLDER });
    expect(listed.occurrences.find((o) => o.date === "2026-12-07")?.slides?.fileId).toBe(next.doc.fileId);
  });

  it("links an existing Drive file by URL (kind must match), without changing its sharing, and unlinks", async () => {
    const { svc, weekly, applied } = await setup();
    const doc = await svc.link(weekly.id, "2026-11-30", "minutes", { url: `https://docs.google.com/document/d/${MINE_DOC}/edit` }, "usr_admin");
    expect(doc).toMatchObject({ fileId: MINE_DOC, origin: "linked", name: "第16回 議事録" });
    expect(applied).toEqual([]);
    await expect(svc.link(weekly.id, "2026-11-30", "slides", { url: MINE_DOC }, "usr_admin")).rejects.toMatchObject({ status: 400 });
    await expect(svc.link(weekly.id, "2026-11-30", "minutes", { url: "https://example.com/x" }, "usr_admin")).rejects.toMatchObject({ status: 400 });
    await expect(svc.link(weekly.id, "2026-11-30", "minutes", { url: "unknownfile_00000001" }, "usr_admin")).rejects.toMatchObject({ status: 400 });
    await svc.unlink(weekly.id, "2026-11-30", "minutes");
    expect((await svc.list(EDITOR)).items[0]!.occurrences.find((o) => o.date === "2026-11-30")?.minutes).toBeNull();
  });

  it("agenda: replaces a whole occurrence's items in order, keeps ids, and drops the missing ones", async () => {
    const { svc, weekly } = await setup();
    expect((await svc.getAgenda(weekly.id, "2026-11-30")).items).toEqual([]);
    const a = await svc.updateAgenda(weekly.id, "2026-11-30", { items: [{ title: " 報告 ", minutes: 10 }, { title: "議論", slidePageId: "p_1", status: "doing" }] }, "usr_admin");
    expect(a.items.map((i) => [i.title, i.minutes, i.slidePageId, i.status])).toEqual([["報告", 10, null, "todo"], ["議論", null, "p_1", "doing"]]);
    const keep = a.items[1]!;
    const b = await svc.updateAgenda(weekly.id, "2026-11-30", { items: [{ id: keep.id, title: "議論", status: "done" }, { title: "その他" }] }, "usr_admin");
    expect(b.items[0]!.id).toBe(keep.id);
    expect((await svc.getAgenda(weekly.id, "2026-11-30")).items.map((i) => [i.title, i.status])).toEqual([["議論", "done"], ["その他", "todo"]]);
    // 別の回には出ない
    expect((await svc.getAgenda(weekly.id, "2026-12-07")).items).toEqual([]);
  });

  it("agenda: an id used by another occurrence gets a fresh id here (not silently dropped), and the other occurrence is untouched", async () => {
    const { svc, weekly } = await setup();
    const a = await svc.updateAgenda(weekly.id, "2026-11-30", { items: [{ title: "報告", minutes: 5 }] }, "usr_admin");
    const copied = await svc.updateAgenda(weekly.id, "2026-12-07", { items: [{ id: a.items[0]!.id, title: "報告（コピー）" }, { title: "新規" }] }, "usr_admin");
    expect(copied.items.map((i) => i.title)).toEqual(["報告（コピー）", "新規"]);
    expect(copied.items[0]!.id).not.toBe(a.items[0]!.id);
    expect((await svc.getAgenda(weekly.id, "2026-12-07")).items.map((i) => i.title)).toEqual(["報告（コピー）", "新規"]);
    expect((await svc.getAgenda(weekly.id, "2026-11-30")).items.map((i) => [i.id, i.title])).toEqual([[a.items[0]!.id, "報告"]]);
  });

  it("agenda: rejects bad input (400), a date that is not an occurrence, and an unknown meeting", async () => {
    const { svc, weekly } = await setup();
    const put = (body: unknown, date = "2026-11-30") => svc.updateAgenda(weekly.id, date, body, "usr_admin");
    await expect(put({})).rejects.toMatchObject({ status: 400 });
    await expect(put({ items: [{ title: " " }] })).rejects.toMatchObject({ status: 400 });
    await expect(put({ items: [{ title: "x", minutes: -1 }] })).rejects.toMatchObject({ status: 400 });
    await expect(put({ items: [{ title: "x", status: "nope" }] })).rejects.toMatchObject({ status: 400 });
    await expect(put({ items: [{ title: "a", status: "doing" }, { title: "b", status: "doing" }] })).rejects.toMatchObject({ status: 400 });
    await expect(put({ items: [{ id: "same", title: "a" }, { id: "same", title: "b" }] })).rejects.toMatchObject({ status: 400 });
    await expect(put({ items: [] }, "2026-12-01")).rejects.toMatchObject({ status: 400 });
    await expect(svc.getAgenda("nope", "2026-11-30")).rejects.toMatchObject({ status: 404 });
  });

  it("404s a single (non-recurring) or unknown meeting", async () => {
    const { svc } = await setup();
    await expect(svc.unlink("nope", "2026-11-30", "minutes")).rejects.toMatchObject({ status: 404 });
  });
});

describe("HTTP /meetings/teirei", () => {
  async function app(keys: identity.PermissionKey[]) {
    const { svc } = await setup();
    return createApp({
      service: {} as never,
      roleGrants: {} as never,
      googleAccount: stubGoogleAccount(),
      authz: memAuthzHolding(...keys),
      meetings: async () => ({}) as never,
      attendance: () => ({}) as never,
      googleLink: () => ({}) as never,
      teirei: () => svc,
    });
  }
  const H = { "x-dub-user-id": "usr_admin", "content-type": "application/json" };

  it("serves the list and creates a blank doc behind app:teirei:* only", async () => {
    const a = await app(["app:teirei:view", "app:teirei:edit"]);
    const list = await a.request("/meetings/teirei", { headers: H });
    expect(list.status).toBe(200);
    const id = ((await list.json()) as teirei.ListTeireiResponse).items[0]!.id;
    const created = await a.request(`/meetings/teirei/${id}/docs/2026-11-30/minutes`, { method: "POST", headers: H, body: JSON.stringify({ from: "blank" }) });
    expect(created.status).toBe(201);
  });

  it("is read-only at 閲覧 and closed without the teirei key (meetings_view alone does not open it)", async () => {
    const viewer = await app(["app:teirei:view"]);
    expect((await viewer.request("/meetings/teirei", { headers: H })).status).toBe(200);
    expect((await viewer.request("/meetings/teirei/x/docs/2026-11-30/minutes", { method: "POST", headers: H, body: "{}" })).status).toBe(403);
    const calOnly = await app(["calendar:meetings_view"]);
    expect((await calOnly.request("/meetings/teirei", { headers: H })).status).toBe(403);
    // 参加者の一覧は meetings_view のまま (teirei:view だけでは見えない)。
    expect((await viewer.request("/meetings/x/attendees", { headers: H })).status).toBe(403);
  });
});
