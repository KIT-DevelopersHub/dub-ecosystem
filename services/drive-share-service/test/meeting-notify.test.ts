// ミーティングの通知: 文面・宛先 (本人を除く)・outbox への書き方 (notification.requested を evt.notification へ)。
// と、ミーティングの作成・変更・削除が通知を出す/出さない条件 (失敗しても操作は失敗しない)。
import { describe, it, expect, vi } from "vitest";
import { createInMemoryMeetingStore } from "../src/meetings-store";
import {
  buildMeetingNotification,
  createOutboxMeetingNotifier,
  formatMeetingWhen,
  NOTIFICATION_TOPIC,
  withoutActor,
  type MeetingNotice,
  type MeetingNotifier,
} from "../src/meeting-notify";
import { staticMemberDirectory } from "../src/member-directory";
import { fakeRoster } from "./helpers";
import { buildMeetings } from "./helpers";
import type { ActiveUser } from "../src/role-membership";

const USERS: ActiveUser[] = [
  { id: "usr_a", email: "a@dub.example", name: "A", roleIds: ["role_dev"] },
  { id: "usr_b", email: "b@dub.example", name: "B", roleIds: ["role_dev"] },
  { id: "usr_c", email: "c@dub.example", name: "C", roleIds: ["role_pr"] },
];
const roster = () => fakeRoster({}, { role_dev: "開発", role_pr: "広報" }, USERS);
const BASE = { title: "開発定例", targetId: "role_dev", startsAt: "2026-10-20T10:00:00.000Z", durationMinutes: 60, recurrence: "none" };

function recorder(fail = false) {
  const sent: MeetingNotice[] = [];
  const notifier: MeetingNotifier = {
    async notify(n) {
      if (fail) throw new Error("outbox down");
      sent.push(n);
    },
  };
  return { sent, notifier };
}

describe("文面と宛先", () => {
  it("日本時間の日時で書く", () => {
    expect(formatMeetingWhen("2026-10-20T10:00:00.000Z", 60)).toBe("10/20(火) 19:00〜20:00");
  });

  it("種類ごとの type と見出し。宛先は重複と null を除く", () => {
    const base = { title: "開発定例", startsAt: "2026-10-20T10:00:00.000Z", durationMinutes: 60 };
    expect(buildMeetingNotification({ ...base, kind: "created", recipientIds: ["u1", "u1", null, "u2"] })).toEqual({
      type: "meeting.created",
      recipientIds: ["u1", "u2"],
      title: "ミーティングが追加されました: 開発定例",
      body: "10/20(火) 19:00〜20:00",
    });
    expect(buildMeetingNotification({ ...base, kind: "updated", recipientIds: [] }).type).toBe("meeting.updated");
    expect(buildMeetingNotification({ ...base, kind: "cancelled", recipientIds: [] }).title).toBe("ミーティングが中止されました: 開発定例");
  });

  it("操作した本人は宛先から外す", () => {
    expect(withoutActor(["u1", "u2", null, "u2"], "u1")).toEqual(["u2"]);
    expect(withoutActor(["u1"], undefined)).toEqual(["u1"]);
  });
});

describe("outbox への書き方", () => {
  const notice: MeetingNotice = { kind: "created", title: "定例", startsAt: "2026-10-20T10:00:00.000Z", durationMinutes: 60, recipientIds: ["u1"], actorId: "u9", requestId: "req_1" };

  it("notification.requested の封筒を evt.notification に 1 件書く", async () => {
    const enqueue = vi.fn(async () => "id");
    await createOutboxMeetingNotifier({} as never, enqueue).notify(notice);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const [, topic, env] = enqueue.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(topic).toBe(NOTIFICATION_TOPIC);
    expect(env).toMatchObject({ name: "notification.requested", requestId: "req_1", actorId: "u9", payload: { type: "meeting.created", recipientIds: ["u1"] } });
    expect(typeof env.id).toBe("string");
  });

  it("宛先が空なら何も書かない", async () => {
    const enqueue = vi.fn(async () => "id");
    await createOutboxMeetingNotifier({} as never, enqueue).notify({ ...notice, recipientIds: [] });
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("ミーティングの操作と通知", () => {
  it("作成：対象の全員に、作った本人を除いて知らせる", async () => {
    const { sent, notifier } = recorder();
    const { service } = buildMeetings({ roster: roster(), notifier });
    await service.create("usr_a", BASE);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "created", title: "開発定例", recipientIds: ["usr_b"], actorId: "usr_a" });
  });

  it("変更：日時・タイトルが変わったときだけ。説明だけの変更では出さない", async () => {
    const { sent, notifier } = recorder();
    const { service } = buildMeetings({ roster: roster(), notifier, now: () => "2026-10-14T00:00:00.000Z" });
    const m = await service.create("usr_admin", BASE);
    sent.length = 0;
    await service.update(m.id, { description: "議題メモ" }, "usr_admin");
    expect(sent).toHaveLength(0);
    await service.update(m.id, { startsAt: "2026-10-21T10:00:00.000Z" }, "usr_a");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "updated", recipientIds: ["usr_b"], startsAt: "2026-10-21T10:00:00.000Z" });
  });

  it("中止：消す前の招待者に知らせる。終わったミーティングは出さない", async () => {
    const { sent, notifier } = recorder();
    let now = "2026-10-14T00:00:00.000Z";
    const { service } = buildMeetings({ roster: roster(), notifier, now: () => now });
    const m = await service.create("usr_admin", BASE);
    sent.length = 0;
    await service.remove(m.id, "usr_a");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "cancelled", recipientIds: ["usr_b"], actorId: "usr_a" });

    const past = await service.create("usr_admin", BASE);
    sent.length = 0;
    now = "2026-11-01T00:00:00.000Z"; // 終わったあと
    await service.remove(past.id, "usr_a");
    expect(sent).toHaveLength(0);
  });

  it("通知が失敗しても、作成・変更・削除は成功する", async () => {
    const { notifier } = recorder(true);
    const store = createInMemoryMeetingStore();
    const { service } = buildMeetings({ roster: roster(), notifier, store });
    const m = await service.create("usr_admin", BASE);
    await expect(service.update(m.id, { title: "新しい名前" }, "usr_admin")).resolves.toMatchObject({ title: "新しい名前" });
    await expect(service.remove(m.id, "usr_admin")).resolves.toBeUndefined();
    expect(store.meetings.size).toBe(0);
  });

  it("notifier が無ければ何も起きない（既存の動き）", async () => {
    const { service } = buildMeetings({ roster: roster() });
    const m = await service.create("usr_admin", BASE);
    await service.remove(m.id);
  });
});

describe("Google が無い人にも知らせる (T-1880)", () => {
  it("作成・変更・中止とも、名簿に Google が無い対象の全員に（本人を除いて）届く", async () => {
    const { sent, notifier } = recorder();
    const { service } = buildMeetings({ roster: roster(), notifier, directory: staticMemberDirectory({}), now: () => "2026-10-14T00:00:00.000Z" });
    const m = await service.create("usr_a", BASE);
    await service.update(m.id, { startsAt: "2026-10-21T10:00:00.000Z" }, "usr_a");
    await service.remove(m.id, "usr_a");
    expect(sent.map((n) => [n.kind, n.recipientIds])).toEqual([["created", ["usr_b"]], ["updated", ["usr_b"]], ["cancelled", ["usr_b"]]]);
  });

  it("宛先が空なら書かず、meeting_notify_skipped を log に出す", async () => {
    const { sent, notifier } = recorder();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service } = buildMeetings({ roster: roster(), notifier });
    await service.create("usr_c", { ...BASE, targetId: "role_pr" }); // 対象は広報＝本人だけ
    const logged = spy.mock.calls.map((c) => String(c[0])).join("\n");
    spy.mockRestore();
    expect(sent).toHaveLength(0);
    expect(logged).toContain("meeting_notify_skipped");
  });
});
