// T-1240 / N-18: イベント ADR（作成 → 提出 → 確定／差し戻し）。権限は新しいキーを足さず既存の
// event:read / event:write / event:admin ＋ 指名された承認者で決める。
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createDbClient } from "@dub/db";
import { makeD1 } from "./d1";
import { makeDeps, call, createApp, fakeAuthz, VIEWER, FULL, EDITOR } from "./harness";
import type { EventRow } from "../src/types";

function seedEvent(deps: ReturnType<typeof makeDeps>, over: Partial<EventRow> = {}): string {
  const row: EventRow = {
    id: "event_hk", orgId: "org_devhub", title: "北陸ITカンファレンス 2027", description: null, phase: "planning",
    startsAt: null, endsAt: null, archivedAt: null, version: 1, createdBy: "user_seed",
    createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", ...over,
  };
  deps.repo.seedEvent(row);
  return row.id;
}
/** 同じリポジトリのまま、別の権限（キー）で作った app。makeDeps は repo の上書きを無視するので差し替える。 */
function appAs(base: ReturnType<typeof makeDeps>, keys: Parameters<typeof fakeAuthz>[0]) {
  return createApp(Object.assign(makeDeps({ ...fakeAuthz(keys) }), { repo: base.repo }));
}
const NEW = { title: "全体受付は初回だけ", decision: "初回来場時だけ必須", reason: "2日目の混雑を抑える", body: "## 背景\n…", originalNo: "ADR-3001" };

async function draft(app: ReturnType<typeof createApp>, ev: string, userId = "user_author") {
  const r = await call(app, "POST", `/events/${ev}/adrs`, { userId, body: NEW });
  expect(r.status).toBe(201);
  return r.json as { id: string; seq: number; version: number };
}

describe("ADR: 作成 → 提出 → 確定", () => {
  it("通しで動く。連番・元の番号・版の写し・判断の記録が残り、確定後は一覧に出る", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);

    const a = await draft(app, ev);
    expect(a.seq).toBe(1);
    const b = await call(app, "POST", `/events/${ev}/adrs`, { userId: "user_author", body: { title: "2本目" } });
    expect(b.json.seq).toBe(2);

    const patched = await call(app, "PATCH", `/events/${ev}/adrs/${a.id}`, { userId: "user_author", body: { version: 1, body: "## 背景\n更新" } });
    expect(patched.status).toBe(200);
    expect(patched.json.version).toBe(2);

    const sub = await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 2, approverId: "user_lead" } });
    expect(sub.status).toBe(200);
    expect(sub.json).toMatchObject({ status: "submitted", approverId: "user_lead" });

    // 提出後は直せない
    const late = await call(app, "PATCH", `/events/${ev}/adrs/${a.id}`, { userId: "user_author", body: { version: 3, title: "x" } });
    expect(late.status).toBe(409);
    expect(late.json.error.code).toBe("EVENT_ADR_INVALID_STATE");

    const ok = await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_lead", body: { version: 3 } });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ status: "decided", decidedBy: "user_lead" });

    const decided = await call(app, "GET", `/events/${ev}/adrs`, { query: { status: "decided" } });
    expect(decided.json.items.map((i: any) => i.id)).toEqual([a.id]);
    const one = await call(app, "GET", `/events/${ev}/adrs/${a.id}`);
    expect(one.json.decisions).toHaveLength(1);
    expect(one.json.originalNo).toBe("ADR-3001");
    expect(deps.repo.adrRevisionsOf(a.id).map((r) => r.kind)).toEqual(["submit", "decide"]);
    expect(deps.audit.records.map((r) => r.action)).toEqual(
      expect.arrayContaining(["event.adr.created", "event.adr.updated", "event.adr.submitted", "event.adr.approved"]),
    );

    // 確定後は直せず、もう一度確定もできない
    expect((await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_lead", body: { version: 4 } })).status).toBe(409);
  });

  it("確定できるのは指名された承認者か管理者（identity:admin）だけ", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const a = await draft(app, ev);
    await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });

    const other = await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_other", body: { version: 2 } });
    expect(other.status).toBe(403);
    const self = await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_author", body: { version: 2 } });
    expect(self.status).toBe(403);

    const adminApp = appAs(deps, [...FULL, "identity:admin"]);
    const byAdmin = await call(adminApp, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_admin", body: { version: 2 } });
    expect(byAdmin.status).toBe(200);
    expect(byAdmin.json.decidedBy).toBe("user_admin");
  });

  it("差し戻しは理由が必須。下書きに戻り、記録が残り、直して出し直せる", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const a = await draft(app, ev);
    await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });

    const noReason = await call(app, "POST", `/events/${ev}/adrs/${a.id}/return`, { userId: "user_lead", body: { version: 2 } });
    expect(noReason.status).toBe(400);
    const ret = await call(app, "POST", `/events/${ev}/adrs/${a.id}/return`, { userId: "user_lead", body: { version: 2, reason: "費用の根拠が無い" } });
    expect(ret.status).toBe(200);
    expect(ret.json).toMatchObject({ status: "draft", submittedAt: null, approverId: "user_lead" });

    const fix = await call(app, "PATCH", `/events/${ev}/adrs/${a.id}`, { userId: "user_author", body: { version: 3, body: "費用を足した" } });
    const again = await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: fix.json.version } });
    expect(again.status).toBe(200); // 承認者は前のまま
    const got = await call(app, "GET", `/events/${ev}/adrs/${a.id}`, { userId: "user_author" });
    expect(got.json.decisions.map((d: any) => [d.outcome, d.reason])).toEqual([["returned", "費用の根拠が無い"]]);
  });

  it("提出には 決めたこと・理由・承認者 が要る。版が古いと 409", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const empty = await call(app, "POST", `/events/${ev}/adrs`, { userId: "user_author", body: { title: "空" } });
    const noApprover = await call(app, "POST", `/events/${ev}/adrs/${empty.json.id}/submit`, { userId: "user_author", body: { version: 1 } });
    expect(noApprover.status).toBe(400);
    const noDecision = await call(app, "POST", `/events/${ev}/adrs/${empty.json.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });
    expect(noDecision.status).toBe(400);
    const stale = await call(app, "PATCH", `/events/${ev}/adrs/${empty.json.id}`, { userId: "user_author", body: { version: 9, title: "x" } });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("EVENT_VERSION_CONFLICT");
  });

  it("下書き・提出済みは 作成者・承認者・event:write の人にだけ見える。確定したものは event:read で全員", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const a = await draft(app, ev);
    const viewer = appAs(deps, VIEWER);

    expect((await call(viewer, "GET", `/events/${ev}/adrs/${a.id}`, { userId: "user_reader" })).status).toBe(404);
    expect((await call(viewer, "GET", `/events/${ev}/adrs`, { userId: "user_reader" })).json.items).toEqual([]);
    expect((await call(viewer, "GET", `/events/${ev}/adrs/${a.id}`, { userId: "user_author" })).status).toBe(200);
    const editor = appAs(deps, EDITOR);
    expect((await call(editor, "GET", `/events/${ev}/adrs`, { userId: "user_staff" })).json.items).toHaveLength(1);

    await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });
    await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_lead", body: { version: 2 } });
    expect((await call(viewer, "GET", `/events/${ev}/adrs/${a.id}`, { userId: "user_reader" })).status).toBe(200);
  });

  it("書く・確定する権限は既存のキーで止まる（閲覧だけの人は作れない／event:write だけの人は確定のルートに入れない）", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const viewer = appAs(deps, VIEWER);
    expect((await call(viewer, "POST", `/events/${ev}/adrs`, { userId: "user_reader", body: NEW })).status).toBe(403);
    const editor = appAs(deps, EDITOR);
    const a = await call(editor, "POST", `/events/${ev}/adrs`, { userId: "user_author", body: NEW });
    expect(a.status).toBe(201);
    expect((await call(editor, "POST", `/events/${ev}/adrs/${a.json.id}/approve`, { userId: "user_author", body: { version: 1 } })).status).toBe(403);
  });

  it("別のイベントの URL では見つからない。アーカイブ済みイベントには作れない。置き換え元は確定済みのものだけ", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const other = seedEvent(deps, { id: "event_other" });
    const arch = seedEvent(deps, { id: "event_arch", archivedAt: "2026-08-02T00:00:00.000Z" });
    const app = createApp(deps);
    const a = await draft(app, ev);
    expect((await call(app, "GET", `/events/${other}/adrs/${a.id}`, { userId: "user_author" })).status).toBe(404);
    expect((await call(app, "POST", `/events/${arch}/adrs`, { userId: "user_author", body: NEW })).status).toBe(409);
    const bad = await call(app, "POST", `/events/${ev}/adrs`, { userId: "user_author", body: { title: "新", supersedesId: a.id } });
    expect(bad.status).toBe(400); // a はまだ下書き
    await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });
    await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_lead", body: { version: 2 } });
    const good = await call(app, "POST", `/events/${ev}/adrs`, { userId: "user_author", body: { title: "新", supersedesId: a.id } });
    expect(good.status).toBe(201);
    expect(good.json.supersedesId).toBe(a.id);
  });
});

describe("D1: migration 0008 + repo on real SQLite", () => {
  it("再実行できる。連番はイベントごとに 1 から。版の合わない更新は false。写しと判断が残る", async () => {
    const { d1, raw } = makeD1();
    for (const f of ["0001_init", "0005_event_venue_capacity", "0008_event_adr", "0008_event_adr"]) {
      raw.exec(readFileSync(new URL(`../../../infra/d1/migrations/event/${f}.sql`, import.meta.url), "utf8"));
    }
    const { createD1EventRepo } = await import("../src/d1-repo");
    const repo = createD1EventRepo(createDbClient(d1, { namespace: "event" }));
    for (const id of ["event_1", "event_2"]) {
      await repo.createEvent({
        id, orgId: "org_devhub", title: "t", description: null, phase: "planning", startsAt: null, endsAt: null,
        archivedAt: null, version: 1, createdBy: "u", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
      });
    }
    const base = {
      originalNo: null, title: "t", status: "draft" as const, decision: "d", reason: "r", body: "b", authorId: "u", approverId: null,
      supersedesId: null, submittedAt: null, decidedAt: null, decidedBy: null, version: 1,
      createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
    };
    const a1 = await repo.createAdr({ ...base, id: "adr_a", eventId: "event_1" });
    const a2 = await repo.createAdr({ ...base, id: "adr_b", eventId: "event_1" });
    const b1 = await repo.createAdr({ ...base, id: "adr_c", eventId: "event_2" });
    expect([a1.seq, a2.seq, b1.seq]).toEqual([1, 2, 1]);

    expect(await repo.updateAdr({ ...a1, title: "new", version: 2 }, 9)).toBe(false);
    expect(await repo.updateAdr({ ...a1, title: "new", status: "submitted", approverId: "lead", version: 2 }, 1)).toBe(true);
    expect((await repo.getAdr("adr_a"))?.title).toBe("new");
    expect((await repo.listAdrs({ eventId: "event_1", status: "submitted" })).map((r) => r.id)).toEqual(["adr_a"]);

    await repo.addAdrRevision({ adrId: "adr_a", rev: await repo.nextAdrRev("adr_a"), kind: "submit", snapshot: { title: "new" }, createdBy: "u", createdAt: "2026-08-02T00:00:00.000Z" });
    expect(await repo.nextAdrRev("adr_a")).toBe(2);
    await repo.addAdrDecision({ id: "d1", adrId: "adr_a", outcome: "returned", reason: "x", decidedBy: "lead", decidedAt: "2026-08-03T00:00:00.000Z" });
    expect((await repo.listAdrDecisions("adr_a")).map((d) => d.outcome)).toEqual(["returned"]);
  });
});

describe("ADR: Dub 内の通知（T-1645・notification.requested）", () => {
  const requested = (deps: ReturnType<typeof makeDeps>) => deps.publisher.events.filter((e) => e.name === "notification.requested");

  it("提出は承認者へ、確定は作成者へ、差し戻しは作成者へ（理由つき）出る", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const a = await draft(app, ev);
    expect(requested(deps)).toHaveLength(0); // 下書きでは出ない

    await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });
    expect(requested(deps).map((e) => e.payload)).toEqual([expect.objectContaining({ type: "event.adr.submitted", recipientIds: ["user_lead"] })]);

    await call(app, "POST", `/events/${ev}/adrs/${a.id}/return`, { userId: "user_lead", body: { version: 2, reason: "費用の根拠が無い" } });
    const ret = requested(deps)[1]!.payload as any;
    expect(ret).toMatchObject({ type: "event.adr.returned", recipientIds: ["user_author"] });
    expect(ret.body).toContain("費用の根拠が無い");

    await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 3 } });
    await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_lead", body: { version: 4 } });
    const all = requested(deps).map((e) => e.payload as any);
    expect(all.map((p) => [p.type, p.recipientIds])).toEqual([
      ["event.adr.submitted", ["user_lead"]],
      ["event.adr.returned", ["user_author"]],
      ["event.adr.submitted", ["user_lead"]],
      ["event.adr.decided", ["user_author"]],
    ]);
    expect(requested(deps).every((e) => e.actorId !== null)).toBe(true);
  });

  it("失敗した操作（403・409・入力不正）では出ない", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const a = await draft(app, ev);
    expect((await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1 } })).status).toBe(400); // 承認者なし
    expect((await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 9, approverId: "user_lead" } })).status).toBe(409);
    await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });
    const before = requested(deps).length;
    expect((await call(app, "POST", `/events/${ev}/adrs/${a.id}/approve`, { userId: "user_other", body: { version: 2 } })).status).toBe(403);
    expect((await call(app, "POST", `/events/${ev}/adrs/${a.id}/return`, { userId: "user_lead", body: { version: 2 } })).status).toBe(400);
    expect(requested(deps)).toHaveLength(before);
  });

  it("宛先が操作した本人のときは出さない（自分を承認者にして提出）", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const a = await draft(app, ev);
    const sub = await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_author" } });
    expect(sub.status).toBe(200);
    expect(requested(deps)).toHaveLength(0);
  });

  it("通知の送信が失敗しても操作は 200 のまま（ログに1行だけ残る）", async () => {
    const deps = makeDeps();
    const ev = seedEvent(deps);
    const app = createApp(deps);
    const a = await draft(app, ev);
    deps.publisher.publish = async () => { throw new Error("outbox down"); };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const sub = await call(app, "POST", `/events/${ev}/adrs/${a.id}/submit`, { userId: "user_author", body: { version: 1, approverId: "user_lead" } });
      expect(sub.status).toBe(200);
      expect(sub.json.status).toBe("submitted");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("event.adr.submitted notify failed");
    } finally {
      warn.mockRestore();
    }
  });
});
