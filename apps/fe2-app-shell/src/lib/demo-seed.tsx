// Demo transport for the composed shell (backend-free showcase build).
//
// The offline `createMockFetch` (mock-api-client.tsx) only answers the shell BOOT
// surface (/me, /bff/home, /auth/*); every feature route falls through to a 404
// envelope so screens show their in-frame fallback. That is right for CI smoke,
// but a *demo* build wants the feature screens populated: navigate to メール /
// イベント / タスク / 通知 / 名簿 and see representative data.
//
// This module layers a richer, read-mostly seed on top of the same MSW-style
// transport swap. It:
//   1. auto-completes login — the demo `/me` returns a broad-permission session,
//      so RequireAuth passes without any OAuth round-trip;
//   2. answers each feature's primary list endpoint (events / tasks / gantt /
//      notifications / mail / identity) from in-memory seed data;
//   3. answers the common detail + benign mutation endpoints (mail thread/read,
//      event detail/actions, notification read) so clicking a row still works.
//
// It is a MOCK: no real gateway, no real data, no real mail is ever sent. Only
// the transport is swapped; the real api-client (session/refresh/requestId/retry/
// error-normalization) runs unchanged over it. Unhandled routes delegate to the
// boot mock and surface as a normal NOT_FOUND (in-frame fallback, never a white
// screen), so "what is seeded vs. still stubbed" stays honest.
import type { ErrorResponse } from "@dub/errors";
import type { auditLog, auth as authTypes, event, gantt, gateway, identity, mail, meeting, notification, task } from "@dub/types";
// Value import (namespace) for the frozen RBAC catalog served to the admin screen.
import { auth as authValues, event as eventValues, identity as identityValues, notification as notificationValues, meeting as meetingValues, appRegistry, mail as mailValues, member as memberValues, hr, hrForm as hrFormValues, hrResult as hrResultValues, sponsor as sponsorValues, goal as goalValues, accounting as accountingValues, privacyPolicy as privacyPolicyValues, lp as lpValues, lpTickets, common as commonValues } from "@dub/types";
import { createMockFetch } from "./mock-api-client.tsx";
import { INQUIRY_KIND_SPECS } from "../shell/inquiry/inquiryKinds.ts";

/** demo で「送った」面談結果メール (実際には送らない)。ローカル確認用に window.__dubDemoHrMails でも見える。 */
export const demoHrOutbox: Array<{ to: string; subject: string; textBody: string }> = [];
if (typeof window !== "undefined") (window as unknown as { __dubDemoHrMails?: typeof demoHrOutbox }).__dubDemoHrMails = demoHrOutbox;
import { createHrInterviewFormDemoStore } from "./demo-hr-interview-form.ts";
import { createHrInterviewsDemoStore } from "./demo-hr-interviews.ts";
import { createSponsorMailDemo } from "./demo-sponsor-mail.ts";
import { createSlackBotDemoStore } from "../features/slackbot/slackBotDemo.ts";
import { buildForwardBody, createCustomEmojiSim, createSlackImportSim, createTimesSim, demoMessageLink, mockUnfurl, seedLaterDemoPrefs, type ImportedChannel } from "../composition/featureEntries";
import { createDemoLpSponsorStore } from "./demo-lp-sponsor.ts";
import { createDemoLpInsightsStore } from "./demo-lp-insights.ts";
import { createTeireiDemoStore } from "../features/teirei/parts/teireiDemo.ts";

const ORG = "org_demo";
const ME_ID = "usr_demo";

// Broad permission set: every primary nav item + its detail screens render.
// Demo-only — the real gateway is authoritative; this just unlocks the UI.
const DEMO_PERMISSIONS: identity.PermissionKey[] = [
  "identity:read",
  "identity:admin",
  "members:roster_view",
  "members:roster_edit",
  "members:mail_view",
  "members:mail_edit",
  // 参加届からのアカウント発行 (人事向け・アドレス + アカウント + 紐付け + 案内メールを 1 回で)。
  "members:onboard_mail",
  // 代理表示 (admin impersonation): メール名簿の「このメンバーとして表示」。
  "identity:impersonate",
  "event:read",
  "event:write",
  "event:admin",
  "task:read",
  "task:write",
  "task:delete",
  "task:edit_all",
  "file:read",
  "notif:inbox:self",
  "notif:prefs:self",
  "notif:admin",
  "notif:broadcast_publish",
  "notif:receive_all",
  "notif:receive_admin",
  "mail:read",
  "mail:send",
  "mail:admin",
  "chat:create",
  "chat:create_private",
  // The real admin role holds chat:moderate (identity 0002): rename / topic / archive /
  // members in the channel details modal. Hard delete is its own key (admin only by default).
  "chat:moderate",
  "chat:delete_channel",
  "chat:slack_import",
  "chat:emoji_import",
  "chat:times",
  "chat:manage_sections",
  "chat:change_visibility",
  "audit:read",
  // The real admin role holds these (identity migrations 0005 / 0017). Drive共有 の「設定」 is
  // 編集 for the demo admin; ?driveSettings=view|none previews the other two levels.
  "drive:read",
  "drive:write",
  "drive:settings_view",
  "drive:settings_edit",
  // LP管理: 公開中の版の切り替え（「この版を公開」ボタンを demo で出すため）。
  "lp:publish",
  // LP管理: チケットの当日受付（受付タブを demo で出すため）。
  "lp:checkin",
  // カレンダー: 予定の登録（予定を作成ボタン）。
  "calendar:schedule_edit",
  // カレンダー > ミーティング: 定例の設定・編集・削除・招待同期まで demo で触れるように。
  "calendar:meetings_view",
  "calendar:meetings_edit",
  // 人事: 応募者の閲覧・選考の操作・参加確定 (admin は identity/0025 で全部持つ)。
  "hr:read",
  "hr:write",
  "hr:admin",
  // スポンサー: 名刺の閲覧・登録/編集・削除 (admin は identity/0027 で全部持つ)。
  "sponsor:read",
  "sponsor:write",
  "sponsor:admin",
  "goals:read",
  "accounting:read",
  // Per-app RBAC gate keys (added by the #270 launcher RBAC): every route is now gated
  // on its `app:<id>:view` key, so the "broad" demo admin must carry the view+edit key
  // for every app or the whole shell 403s. Sourced from the SoT manifest so new apps are
  // covered automatically.
  ...appRegistry.allAppAccessKeys(),
];

const DEMO_ME: gateway.MeResponse = {
  user: { id: ME_ID, displayName: "デモ 管理者", avatarUrl: null },
  orgId: ORG,
  permissions: DEMO_PERMISSIONS,
  sessionExpiresAt: Date.now() + 60 * 60 * 1000,
};

// ── events ────────────────────────────────────────────────────────────────────
const EVENTS: event.EventSummary[] = [
  { id: "evt_1", title: "北陸ITカンファレンス 2026", phase: "preparing", startsAt: "2026-08-05T01:00:00Z" },
  { id: "evt_2", title: "運営定例ミーティング", phase: "planning", startsAt: "2026-08-12T09:00:00Z" },
  { id: "evt_3", title: "学生ハッカソン Hackit 秋", phase: "open", startsAt: "2026-09-01T00:00:00Z" },
];

// AI のまとめ (#879) demo = the production default: flag OFF, no LLM. The server then
// sends a preview built from the event's own rows (facts + actions) and deterministic
// 食い違い; evt_1 carries one (the legacy free-text 定員 says 250).
function demoDigestState(eventId: string): event.GetEventDigestResponse {
  const ev = EVENT_DETAIL[eventId];
  const link = `/events?eventId=${eventId}`;
  const lines: event.EventDigestLine[] = ev
    ? [
        {
          text: [`イベント「${ev.title}」`, ev.startsAt ? `開催日 ${ev.startsAt.slice(0, 10)}` : "", ev.venue ? `会場 ${ev.venue}` : "", typeof ev.capacity === "number" ? `定員 ${ev.capacity}人` : ""]
            .filter((p) => p !== "")
            .join("・"),
          source: "event",
          link,
        },
        ...ev.actions.map((a) => ({ text: `アクション「${a.title}」`, source: "actions" as const, link: `/events/${eventId}` })),
      ]
    : [];
  const discrepancies: event.EventDigestDiscrepancy[] =
    eventId === "evt_1" ? [{ field: "capacity", eventValue: "300", sourceValue: "250", source: "event", link }] : [];
  return {
    enabled: false,
    provider: { id: "offline", status: "disabled" },
    digest: null,
    preview: { lines, discrepancies, collectedAt: isoNow() },
  };
}

const EVENT_DETAIL: Record<string, event.EventDetail> = {
  evt_1: {
    version: 3,
    id: "evt_1",
    orgId: ORG,
    title: "北陸ITカンファレンス 2026",
    description: "北陸最大級の技術カンファレンス。会場運営・登壇者調整・広報を横断で進行中。",
    phase: "preparing",
    startsAt: "2026-08-05T01:00:00Z",
    endsAt: "2026-08-05T09:00:00Z",
    venue: "金沢工業大学 扇が丘キャンパス",
    capacity: 300,
    archivedAt: null,
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
    actions: [
      { id: "act_1", eventId: "evt_1", kind: "task_management", title: "会場設営タスク" },
      { id: "act_2", eventId: "evt_1", kind: "announcement", title: "参加者への案内メール" },
    ],
  },
  // evt_2 is one of the two events the Home dashboard's "直近のイベント" card
  // links to (see /bff/home's upcomingEvents = EVENTS.slice(0, 2) below), so it
  // needs a detail entry too — otherwise clicking that row 404s ("イベントが見つ
  // かりません") even though the SPA navigation itself is correct.
  evt_2: {
    version: 1,
    id: "evt_2",
    orgId: ORG,
    title: "運営定例ミーティング",
    description: "毎週の運営定例。進捗共有と次アクションの確認を行う。",
    phase: "planning",
    startsAt: "2026-08-12T09:00:00Z",
    endsAt: "2026-08-12T10:00:00Z",
    archivedAt: null,
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
    actions: [{ id: "act_3", eventId: "evt_2", kind: "announcement", title: "定例アジェンダ共有" }],
  },
};

// 使うアプリ (per-event enabled apps). In-session like the event edits above.
// evt_1 = the default set + 運営メンバー + 定例 Meeting, evt_2 = the default set a NEW event gets,
// evt_3 = never configured (legacy) => every app, exactly like prod's existing events.
const DEMO_EVENT_APPS: Record<string, { apps: string[]; updatedAt: string }> = {
  evt_1: { apps: [...eventValues.EVENT_DEFAULT_ENABLED_APPS, "members", "teirei"], updatedAt: "2026-11-01T00:00:00Z" },
  evt_2: { apps: [...eventValues.EVENT_DEFAULT_ENABLED_APPS], updatedAt: "2026-11-01T00:00:00Z" },
};
function demoEventApps(eventId: string): event.EventAppsResponse {
  const row = DEMO_EVENT_APPS[eventId];
  return {
    eventId,
    enabledApps: eventValues.resolveEnabledApps(row?.apps),
    customized: row !== undefined,
    updatedAt: row?.updatedAt ?? null,
  };
}

const EVENT_ACTIONS: Record<string, event.DubAction[]> = {
  evt_1: [
    {
      version: 1,
      id: "act_1",
      eventId: "evt_1",
      kind: "task_management",
      title: "会場設営タスク",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-08-01T00:00:00Z",
    },
    {
      version: 1,
      id: "act_2",
      eventId: "evt_1",
      kind: "announcement",
      title: "参加者への案内メール",
      sortOrder: 1,
      archivedAt: null,
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-08-01T00:00:00Z",
    },
  ],
  evt_2: [
    {
      version: 1,
      id: "act_3",
      eventId: "evt_2",
      kind: "announcement",
      title: "定例アジェンダ共有",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-08-01T00:00:00Z",
    },
  ],
};

// ── tasks ───────────────────────────────────────────────────────────────────
// teamId is seeded here so the gantt's 並び替え→チーム順 groups these rows into
// colour-coded team brackets (統括/開発/当日進行 …) — the same team ids/colours the
// member roster seeds (createMembersStore). Two tasks per team so each bracket spans
// a legible range.
const TASKS: task.Task[] = [
  {
    version: 2, id: "tsk_1", eventId: "evt_1", title: "登壇者スケジュール確定", description: "全12セッションの時間割を確定する",
    status: "in_progress", priority: "high", assigneeId: ME_ID, teamId: "team_hq", dueAt: "2026-08-03T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z",
  },
  {
    version: 1, id: "tsk_2", eventId: "evt_1", title: "会場レイアウト図作成", description: null,
    status: "todo", priority: "medium", assigneeId: ME_ID, teamId: "team_dev", dueAt: "2026-08-04T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-05T00:00:00Z", updatedAt: "2026-07-20T00:00:00Z",
  },
  {
    version: 1, id: "tsk_3", eventId: "evt_1", title: "スポンサー請求書送付", description: "確定した3社へ請求",
    status: "done", priority: "urgent", assigneeId: "usr_bob", teamId: "team_ops", dueAt: "2026-07-25T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-02T00:00:00Z", updatedAt: "2026-07-24T00:00:00Z",
  },
  {
    version: 1, id: "tsk_4", eventId: "evt_1", title: "受付システム連携確認", description: null,
    status: "blocked", priority: "medium", assigneeId: null, teamId: "team_hq", dueAt: null, origin: "github",
    archivedAt: null, createdAt: "2026-07-10T00:00:00Z", updatedAt: "2026-07-28T00:00:00Z",
  },
  {
    version: 1, id: "tsk_5", eventId: "evt_1", title: "運営ツール名簿連携", description: "名簿とタスクの連携確認",
    status: "in_progress", priority: "high", assigneeId: ME_ID, teamId: "team_dev", dueAt: "2026-08-06T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-12T00:00:00Z", updatedAt: "2026-07-30T00:00:00Z",
  },
  {
    version: 1, id: "tsk_6", eventId: "evt_1", title: "当日タイムテーブル作成", description: null,
    status: "todo", priority: "low", assigneeId: "usr_bob", teamId: "team_ops", dueAt: "2026-08-08T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-14T00:00:00Z", updatedAt: "2026-07-31T00:00:00Z",
  },
  // ── 階層集計デモ (3-level WBS: 祖父tsk_10 → 親tsk_11 → 葉tsk_12/13/14) ──────────
  // Regression fixture for the recursive parent-status roll-up (症状#1〜#3): tsk_10
  // has only ONE direct child (tsk_11), so its displayed status/bar can only be
  // correct if the aggregation walks all the way down to the THREE leaves under
  // tsk_11 — 2 levels below tsk_10. Leaves are 2x done + 1x blocked (mixed, majority
  // = done) so both the proportional bar colouring AND the dropdown's plurality
  // pick are visible/checkable at a glance.
  {
    version: 1, id: "tsk_10", eventId: "evt_1", title: "階層集計デモ：全体進行（3階層サンプル）", description: "子孫タスクの完了状況から自動集計される表示専用ステータスの確認用",
    status: "todo", priority: "medium", assigneeId: null, teamId: "team_hq", dueAt: "2026-08-15T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z",
  },
  {
    version: 1, id: "tsk_11", eventId: "evt_1", title: "階層集計デモ：中間フェーズ", description: null,
    status: "todo", priority: "medium", assigneeId: null, teamId: "team_hq", dueAt: "2026-08-14T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z",
  },
  {
    version: 1, id: "tsk_12", eventId: "evt_1", title: "階層集計デモ：作業A", description: null,
    status: "done", priority: "medium", assigneeId: ME_ID, teamId: "team_hq", dueAt: "2026-08-10T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z",
  },
  {
    version: 1, id: "tsk_13", eventId: "evt_1", title: "階層集計デモ：作業B", description: null,
    status: "done", priority: "medium", assigneeId: ME_ID, teamId: "team_hq", dueAt: "2026-08-12T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z",
  },
  {
    version: 1, id: "tsk_14", eventId: "evt_1", title: "階層集計デモ：作業C", description: null,
    status: "blocked", priority: "medium", assigneeId: "usr_bob", teamId: "team_hq", dueAt: "2026-08-13T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z",
  },
  // ── evt_3 (学生ハッカソン Hackit 秋) — a 2nd event WITH a gantt so the global
  //    header イベント switcher demonstrably reloads the timeline on switch. ──
  {
    version: 1, id: "hk_1", eventId: "evt_3", title: "Hackit: 会場・日程確定", description: null,
    status: "done", priority: "high", assigneeId: ME_ID, teamId: "team_ops", startAt: "2026-08-01T00:00:00Z", dueAt: "2026-08-20T00:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z",
  },
  {
    version: 1, id: "hk_2", eventId: "evt_3", title: "Hackit: 協賛・賞品調整", description: null,
    status: "in_progress", priority: "medium", assigneeId: "usr_bob", teamId: "team_ops", startAt: "2026-08-10T00:00:00Z", dueAt: "2026-09-05T00:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-10T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z",
  },
  {
    version: 1, id: "hk_3", eventId: "evt_3", title: "Hackit: 募集LP・告知", description: null,
    status: "in_progress", priority: "high", assigneeId: ME_ID, teamId: "team_dev", startAt: "2026-08-15T00:00:00Z", dueAt: "2026-09-10T00:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-15T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z",
  },
  {
    version: 1, id: "hk_4", eventId: "evt_3", title: "Hackit: 当日運営・審査", description: null,
    status: "todo", priority: "urgent", assigneeId: ME_ID, teamId: "team_hq", startAt: "2026-09-20T00:00:00Z", dueAt: "2026-09-21T00:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-20T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z",
  },
  ...calendarDemoTasks(),
];

// カレンダー demo: a few 予定 around TODAY (the fixed seeds above sit in Aug–Sep, so a
// calendar opened today would be empty). Timed ones carry the local offset exactly
// like the calendar writes them; 終日 ones are UTC-midnight dates like マイタスク's.
function calendarDemoTasks(): task.Task[] {
  const pad = (n: number) => String(n).padStart(2, "0");
  const base = new Date();
  const dateKey = (offset: number) => {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const tz = (() => {
    const off = -base.getTimezoneOffset();
    return `${off >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  })();
  const at = (offset: number, hhmm: string) => `${dateKey(offset)}T${hhmm}:00${tz}`;
  const allDay = (offset: number) => `${dateKey(offset)}T00:00:00.000Z`;
  const mk = (
    id: string, title: string, status: task.TaskStatus, startAt: string, dueAt: string, description: string | null = null,
  ): task.Task => ({
    version: 1, id, eventId: null, title, description, status, priority: "medium", assigneeId: ME_ID, createdBy: ME_ID,
    teamId: null, startAt, dueAt, origin: "internal", archivedAt: null, createdAt: isoNowSeed(), updatedAt: isoNowSeed(),
  });
  return [
    mk("cal_1", "運営定例ミーティング", "in_progress", at(0, "10:00"), at(0, "11:00"), "#ミーティング\n#ラベル:role_lead\n進捗共有と次アクションの確認"),
    mk("cal_2", "スポンサー打ち合わせ", "todo", at(0, "13:00"), at(0, "14:30"), "#ミーティング"),
    mk("cal_3", "会場への連絡", "todo", at(0, "13:30"), at(0, "14:00")),
    mk("cal_4", "ふりかえり会", "done", at(-1, "15:00"), at(-1, "16:00")),
    mk("cal_5", "登壇資料 提出締切", "blocked", allDay(1), allDay(1)),
    mk("cal_6", "北陸ITカンファレンス 準備週間", "todo", allDay(2), allDay(4), "#ラベル:role_member"),
    mk("cal_7", "デザインレビュー", "todo", at(2, "16:00"), at(2, "17:00")),
    mk("cal_8", "休暇", "todo", allDay(5), allDay(6), "#休暇\n急ぎの連絡はチャットへ"),
    mk("cal_9", "開会式 予行練習", "todo", at(3, "18:00"), at(3, "19:30"), "#予行練習\n#ラベル:role_member"),
    // タスク (マイタスク/ガント側・日付だけ): 個人 / 自分のチーム / 他人のチーム分。
    mk("cal_t1", "交通費の精算", "todo", allDay(1), allDay(1)),
    { ...mk("cal_t2", "受付マニュアル更新", "in_progress", allDay(0), allDay(2)), teamId: "team_hq" },
    { ...mk("cal_t3", "名簿インポート検証", "todo", allDay(3), allDay(3)), teamId: "team_dev" },
    { ...mk("cal_t4", "配信機材の手配", "todo", allDay(1), allDay(1)), teamId: "team_hq", assigneeId: "usr_bob", createdBy: "usr_bob" },
    { ...mk("cal_t5", "当日シフト表 確定", "done", allDay(-1), allDay(-1)), teamId: "team_hq", assigneeId: "usr_bob", createdBy: "usr_bob" },
    // 他のメンバーの予定 (サイドバーの「ユーザーを検索」で追加すると表示される)。
    { ...mk("cal_p1", "会場下見", "todo", at(0, "15:00"), at(0, "16:30")), assigneeId: "usr_bob", createdBy: "usr_bob" },
    { ...mk("cal_p2", "休暇", "todo", allDay(2), allDay(3), "#休暇"), assigneeId: "usr_bob", createdBy: "usr_bob" },
    { ...mk("cal_p3", "デザイン相談会", "todo", at(1, "11:00"), at(1, "12:00"), "#ミーティング"), assigneeId: "usr_emi", createdBy: "usr_emi" },
    { ...mk("cal_p4", "協賛企業訪問", "todo", at(3, "14:00"), at(3, "15:30")), assigneeId: "usr_emi", createdBy: "usr_emi" },
  ];
}

function isoNowSeed(): string {
  return new Date().toISOString();
}

const GANTT: Record<string, gantt.GanttChartDTO> = {
  evt_1: {
    eventId: "evt_1",
    rows: [
      // teamId mirrors each row's TASKS entry above so the gantt's チーム順 grouping
      // AND the task-number prefix (team-code.ts) both reflect the row's real team —
      // this DTO used to omit teamId entirely, which silently showed every task
      // number with NO team prefix in this demo (a gap in the fixture, independent
      // of the task-number-team-prefix fix itself).
      { taskId: "tsk_1", title: "登壇者スケジュール確定", startsAt: "2026-07-28T00:00:00Z", endsAt: "2026-08-03T00:00:00Z", progressPercent: 40, assigneeId: ME_ID, teamId: "team_hq", hasChildren: true },
      // child of tsk_1 (same 統括チーム) — placed right after its parent so the WBS is
      // contiguous; used to prove the team rail stays straight across an indented child.
      { taskId: "tsk_4", title: "受付システム連携確認", startsAt: "2026-07-25T00:00:00Z", endsAt: "2026-08-02T00:00:00Z", progressPercent: 0, assigneeId: null, teamId: "team_hq", parentTaskId: "tsk_1", depth: 1 },
      { taskId: "tsk_2", title: "会場レイアウト図作成", startsAt: "2026-07-30T00:00:00Z", endsAt: "2026-08-04T00:00:00Z", progressPercent: 0, assigneeId: ME_ID, teamId: "team_dev" },
      { taskId: "tsk_3", title: "スポンサー請求書送付", startsAt: "2026-07-20T00:00:00Z", endsAt: "2026-07-25T00:00:00Z", progressPercent: 100, assigneeId: "usr_bob", teamId: "team_ops" },
      { taskId: "tsk_5", title: "運営ツール名簿連携", startsAt: "2026-07-29T00:00:00Z", endsAt: "2026-08-06T00:00:00Z", progressPercent: 30, assigneeId: ME_ID, teamId: "team_dev" },
      { taskId: "tsk_6", title: "当日タイムテーブル作成", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-08T00:00:00Z", progressPercent: 0, assigneeId: "usr_bob", teamId: "team_ops" },
      // 階層集計デモ: tsk_10(祖父) -> tsk_11(親) -> tsk_12/13/14(葉、2完了+1ブロック)。
      // tsk_10 の直接の子は tsk_11 だけ — バー/ドロップダウンが正しければ、2階層下の
      // 3枚の葉から再帰集計された「完了寄り」が出る(祖父の直下だけを見ていたら出ない)。
      { taskId: "tsk_10", title: "階層集計デモ：全体進行（3階層サンプル）", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-15T00:00:00Z", progressPercent: 0, assigneeId: null, teamId: "team_hq", hasChildren: true },
      { taskId: "tsk_11", title: "階層集計デモ：中間フェーズ", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-14T00:00:00Z", progressPercent: 0, assigneeId: null, teamId: "team_hq", parentTaskId: "tsk_10", depth: 1, hasChildren: true },
      { taskId: "tsk_12", title: "階層集計デモ：作業A", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-10T00:00:00Z", progressPercent: 100, assigneeId: ME_ID, teamId: "team_hq", parentTaskId: "tsk_11", depth: 2 },
      { taskId: "tsk_13", title: "階層集計デモ：作業B", startsAt: "2026-08-05T00:00:00Z", endsAt: "2026-08-12T00:00:00Z", progressPercent: 100, assigneeId: ME_ID, teamId: "team_hq", parentTaskId: "tsk_11", depth: 2 },
      { taskId: "tsk_14", title: "階層集計デモ：作業C", startsAt: "2026-08-07T00:00:00Z", endsAt: "2026-08-13T00:00:00Z", progressPercent: 0, assigneeId: "usr_bob", teamId: "team_hq", parentTaskId: "tsk_11", depth: 2 },
    ],
    dependencies: [
      { id: "tsk_2->tsk_1", fromTaskId: "tsk_1", toTaskId: "tsk_2", type: "FS", lagDays: 0 },
    ],
  },
  evt_3: {
    eventId: "evt_3",
    rows: [
      { taskId: "hk_1", title: "Hackit: 会場・日程確定", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-20T00:00:00Z", progressPercent: 100, assigneeId: ME_ID, teamId: "team_ops" },
      { taskId: "hk_2", title: "Hackit: 協賛・賞品調整", startsAt: "2026-08-10T00:00:00Z", endsAt: "2026-09-05T00:00:00Z", progressPercent: 50, assigneeId: "usr_bob", teamId: "team_ops" },
      { taskId: "hk_3", title: "Hackit: 募集LP・告知", startsAt: "2026-08-15T00:00:00Z", endsAt: "2026-09-10T00:00:00Z", progressPercent: 30, assigneeId: ME_ID, teamId: "team_dev" },
      { taskId: "hk_4", title: "Hackit: 当日運営・審査", startsAt: "2026-09-20T00:00:00Z", endsAt: "2026-09-21T00:00:00Z", progressPercent: 0, assigneeId: ME_ID, teamId: "team_hq" },
    ],
    dependencies: [
      { id: "hk_1->hk_4", fromTaskId: "hk_1", toTaskId: "hk_4", type: "FS", lagDays: 0 },
    ],
  },
};

// Serve the gantt DTO the way gantt-service does: a work-package (hasChildren) row's OWN
// startsAt/endsAt are NULL — the span is DERIVED from its children (the client rolls it up
// for the bar AND the parent's detail 開始/終了). Echoing a parent's stored dates here would
// diverge from prod (the exact mock/prod drift that shipped a broken build), so we null
// them on read. Leaves keep their dates. This makes the demo reproduce prod faithfully.
function ganttDtoFor(ev: string): gantt.GanttChartDTO {
  const dto = GANTT[ev];
  if (!dto) return { eventId: ev as gantt.GanttChartDTO["eventId"], rows: [], dependencies: [] };
  const rows = dto.rows.map((r) => (r.hasChildren ? { ...r, startsAt: null, endsAt: null } : r));
  return { ...dto, rows };
}

/** Persist a bar's window (leaf move/resize) or a detail date edit onto BOTH the task
 *  columns and the gantt row, so a reload / refetch reflects it. Mirrors gantt-service +
 *  task-service (startsAt↔startAt, endsAt↔dueAt). */
function applyScheduleToDemo(taskId: string, startsAt: string | null, endsAt: string | null): task.Task | null {
  const t = TASKS.find((x) => x.id === taskId);
  if (!t) return null;
  t.startAt = startsAt;
  t.dueAt = endsAt;
  t.updatedAt = new Date().toISOString();
  t.version += 1;
  for (const dto of Object.values(GANTT)) {
    const row = dto.rows.find((r) => r.taskId === taskId);
    if (row) {
      row.startsAt = startsAt;
      row.endsAt = endsAt;
    }
  }
  return t;
}

// Per-user gantt view state (zoom / collapsed / manual drag order). Mutable in-session
// so a drag-reorder PERSISTS across the round-trip — otherwise the reorder would snap
// back (the SortableList's optimistic override releases once the persisted order fails
// to return). Keyed by eventId; seeded lazily on first GET.
const GANTT_VIEWS: Record<string, gantt.GanttViewState> = {};
function ganttViewFor(eventId: string): gantt.GanttViewState {
  const ev = eventId as gantt.GanttViewState["eventId"];
  if (!GANTT_VIEWS[eventId]) GANTT_VIEWS[eventId] = { eventId: ev, zoom: "week", collapsedTaskIds: [], orderedTaskIds: [] };
  return GANTT_VIEWS[eventId]!;
}

// Shared event-detail-page section layout (D&D order/visibility of 重要リンク/連絡先/
// 概要/... — see @dub/fe3-event-action's EventDetailsPanel). UNLIKE GANTT_VIEWS above
// (in-memory, per-session only), this is localStorage-backed like the mail Sent/
// thread-flags stores below — a demo reviewer reloading mid-review must still see
// their reorder/hide hold. Version-locked with the SAME error code the real
// event-service returns (EVENT_VERSION_CONFLICT) so the optimistic-mutation rollback
// path is exercised identically to staging/prod.
interface DemoSectionLayoutData {
  order: string[];
  hidden: string[];
}
interface DemoSectionLayout {
  eventId: string;
  data: DemoSectionLayoutData;
  version: number;
  updatedAt: string | null;
}
function sectionLayoutKey(eventId: string): string {
  return `dub_demo_section_layout:${eventId}`;
}
function loadDemoSectionLayout(eventId: string): DemoSectionLayout {
  try {
    const raw = globalThis.localStorage?.getItem(sectionLayoutKey(eventId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DemoSectionLayout> & { data?: Partial<DemoSectionLayoutData> };
      const order = Array.isArray(parsed.data?.order) ? parsed.data!.order.filter((x): x is string => typeof x === "string") : [];
      const hidden = Array.isArray(parsed.data?.hidden) ? parsed.data!.hidden.filter((x): x is string => typeof x === "string") : [];
      return {
        eventId,
        version: typeof parsed.version === "number" ? parsed.version : 0,
        updatedAt: parsed.updatedAt ?? null,
        data: { order, hidden },
      };
    }
  } catch {
    /* private mode / quota — fall through to the default layout */
  }
  return { eventId, data: { order: [], hidden: [] }, version: 0, updatedAt: null };
}
function saveDemoSectionLayout(next: DemoSectionLayout): void {
  try {
    globalThis.localStorage?.setItem(sectionLayoutKey(next.eventId), JSON.stringify(next));
  } catch {
    /* private mode / quota — non-fatal for the demo */
  }
}

// ── notifications ─────────────────────────────────────────────────────────────
// 通知設定の上書き (in-session; a reload resets like the rest of the demo).
const DEMO_NOTIF_PREFS = new Map<string, notification.PreferenceEntry>();
const NOTIFICATIONS: notification.InboxItem[] = [
  { id: "ntf_1", type: "task.assigned", title: "タスクが割り当てられました", body: "「登壇者スケジュール確定」があなたに割り当てられました。", readAt: null, createdAt: "2026-08-02T02:00:00Z", resourceType: "task", resourceId: "tsk_1" },
  { id: "ntf_2", type: "mail.received", title: "新着メール", body: "山田 花子さんからメールが届いています。", readAt: null, createdAt: "2026-08-02T01:00:00Z", resourceType: "mail_message", resourceId: "msg_1" },
  { id: "ntf_3", type: "event.phase_changed", title: "イベントのフェーズが変更されました", body: "「北陸ITカンファレンス 2026」が preparing になりました。", readAt: "2026-08-01T00:00:00Z", createdAt: "2026-08-01T00:00:00Z", resourceType: "event", resourceId: "evt_1" },
  // チャット (chat.mention / chat.dm, via chat.message.created -> notification, in_app
  // default-ON exception). resourceType "channel" deep-links into fe6-chat's own route
  // (NotificationCard.itemLinkUrl -> /chat/channels/:id).
  { id: "ntf_4", type: "chat.mention", title: "メンションされました", body: "#project-alpha でメンションされました。", readAt: null, createdAt: "2026-08-02T03:00:00Z", resourceType: "channel", resourceId: "chan_demo_alpha" },
  { id: "ntf_5", type: "chat.dm", title: "ダイレクトメッセージが届きました", body: "山田さんからダイレクトメッセージが届きました。", readAt: null, createdAt: "2026-08-02T02:45:00Z", resourceType: "channel", resourceId: "chan_demo_dm_yamada" },
  // Enough unread rows to overflow the header bell dialog, so its pinned header/footer
  // (only the list scrolls) is checkable in the demo.
  { id: "ntf_6", type: "task.due_soon", title: "タスクの期限が近づいています", body: "「会場レイアウト確定」の期限は明日です。", readAt: null, createdAt: "2026-08-02T00:50:00Z", resourceType: "task", resourceId: "tsk_2" },
  { id: "ntf_7", type: "chat.mention", title: "メンションされました", body: "#project-alpha で受付ボランティアの集合時間についてメンションされました。", readAt: null, createdAt: "2026-08-02T00:40:00Z", resourceType: "channel", resourceId: "chan_demo_alpha" },
  { id: "ntf_8", type: "task.assigned", title: "タスクが割り当てられました", body: "「スポンサー資料の最終確認」があなたに割り当てられました。", readAt: null, createdAt: "2026-08-02T00:30:00Z", resourceType: "task", resourceId: "tsk_3" },
  { id: "ntf_9", type: "mail.received", title: "新着メール", body: "佐藤 太郎さんから登壇資料についてのメールが届いています。", readAt: null, createdAt: "2026-08-02T00:20:00Z", resourceType: "mail_message", resourceId: "msg_2" },
  { id: "ntf_10", type: "event.reminder", title: "イベントのリマインダー", body: "「北陸ITカンファレンス 2026」の運営ミーティングは本日 19:00 からです。", readAt: null, createdAt: "2026-08-02T00:10:00Z", resourceType: "event", resourceId: "evt_1" },
  { id: "ntf_11", type: "task.completed", title: "タスクが完了しました", body: "「受付名簿の作成」が完了になりました。", readAt: null, createdAt: "2026-08-02T00:00:00Z", resourceType: "task", resourceId: "tsk_4" },
  { id: "ntf_12", type: "chat.dm", title: "ダイレクトメッセージが届きました", body: "山田さんから懇親会の会場についてメッセージが届きました。", readAt: null, createdAt: "2026-08-01T23:50:00Z", resourceType: "channel", resourceId: "chan_demo_dm_yamada" },
  { id: "ntf_13", type: "event.invited", title: "イベントに招待されました", body: "「運営定例ミーティング」に招待されました。", readAt: null, createdAt: "2026-08-01T23:40:00Z", resourceType: "event", resourceId: "evt_2" },
  { id: "ntf_14", type: "task.due_soon", title: "タスクの期限が近づいています", body: "「当日タイムテーブル作成」の期限は 3 日後です。", readAt: null, createdAt: "2026-08-01T23:30:00Z", resourceType: "task", resourceId: "tsk_5" },
  { id: "ntf_15", type: "mail.received", title: "新着メール", body: "会場担当者から搬入時間の確認メールが届いています。", readAt: null, createdAt: "2026-08-01T23:20:00Z", resourceType: "mail_message", resourceId: "msg_3" },
  { id: "ntf_16", type: "chat.mention", title: "メンションされました", body: "#project-alpha でノベルティの発注数についてメンションされました。", readAt: null, createdAt: "2026-08-01T23:10:00Z", resourceType: "channel", resourceId: "chan_demo_alpha" },
  { id: "ntf_17", type: "task.assigned", title: "タスクが割り当てられました", body: "「アンケートフォーム作成」があなたに割り当てられました。", readAt: null, createdAt: "2026-08-01T23:00:00Z", resourceType: "task", resourceId: "tsk_10" },
  { id: "ntf_18", type: "event.phase_changed", title: "イベントのフェーズが変更されました", body: "「運営定例ミーティング」が planning になりました。", readAt: null, createdAt: "2026-08-01T22:50:00Z", resourceType: "event", resourceId: "evt_2" },
  { id: "ntf_19", type: "task.completed", title: "タスクが完了しました", body: "「告知ツイートの予約」が完了になりました。", readAt: null, createdAt: "2026-08-01T22:40:00Z", resourceType: "task", resourceId: "tsk_11" },
  { id: "ntf_20", type: "chat.dm", title: "ダイレクトメッセージが届きました", body: "山田さんから当日の集合場所についてメッセージが届きました。", readAt: null, createdAt: "2026-08-01T22:30:00Z", resourceType: "channel", resourceId: "chan_demo_dm_yamada" },
  { id: "ntf_21", type: "task.due_soon", title: "タスクの期限が近づいています", body: "「司会台本の作成」の期限は明日です。", readAt: null, createdAt: "2026-08-01T22:20:00Z", resourceType: "task", resourceId: "tsk_6" },
  { id: "ntf_22", type: "chat.mention", title: "メンションされました", body: "#project-alpha で懇親会の参加人数についてメンションされました。", readAt: null, createdAt: "2026-08-01T22:18:00Z", resourceType: "channel", resourceId: "chan_demo_alpha" },
  { id: "ntf_23", type: "mail.received", title: "新着メール", body: "スポンサー企業から協賛内容の確認メールが届いています。", readAt: null, createdAt: "2026-08-01T22:16:00Z", resourceType: "mail_message", resourceId: "msg_2" },
  { id: "ntf_24", type: "event.reminder", title: "イベントのリマインダー", body: "「北陸ITカンファレンス 2026」のリハーサルは明日 10:00 からです。", readAt: null, createdAt: "2026-08-01T22:14:00Z", resourceType: "event", resourceId: "evt_1" },
  { id: "ntf_25", type: "task.assigned", title: "タスクが割り当てられました", body: "「名札の印刷」があなたに割り当てられました。", readAt: null, createdAt: "2026-08-01T22:12:00Z", resourceType: "task", resourceId: "tsk_12" },
  { id: "ntf_26", type: "chat.dm", title: "ダイレクトメッセージが届きました", body: "山田さんから備品リストについてメッセージが届きました。", readAt: null, createdAt: "2026-08-01T22:10:00Z", resourceType: "channel", resourceId: "chan_demo_dm_yamada" },
  { id: "ntf_27", type: "task.completed", title: "タスクが完了しました", body: "「会場の下見」が完了になりました。", readAt: null, createdAt: "2026-08-01T22:08:00Z", resourceType: "task", resourceId: "tsk_13" },
  { id: "ntf_28", type: "mail.received", title: "新着メール", body: "登壇者からスライド提出のメールが届いています。", readAt: null, createdAt: "2026-08-01T22:06:00Z", resourceType: "mail_message", resourceId: "msg_3" },
  { id: "ntf_29", type: "chat.mention", title: "メンションされました", body: "#project-alpha で配信機材の手配についてメンションされました。", readAt: null, createdAt: "2026-08-01T22:04:00Z", resourceType: "channel", resourceId: "chan_demo_alpha" },
  { id: "ntf_30", type: "event.invited", title: "イベントに招待されました", body: "「スタッフ打ち上げ」に招待されました。", readAt: null, createdAt: "2026-08-01T22:02:00Z", resourceType: "event", resourceId: "evt_2" },
];

// audience='admin' notifications powering the Notification管理 screen
// (/notifications/manage, gated on notif:broadcast_publish). Mutable in-session so
// the "メンバーへ公開" action persists (row stays 公開済み on reload) and the
// optimistic UI is confirmed by the (demo) server. Mirrors the three auto-admin
// notification kinds: deploy done / feature published / feedback.
const ADMIN_NOTIFICATIONS: notification.AdminNotificationItem[] = [
  { id: "ntfn_adm_0001", type: "deploy.deployment.status_changed", title: "デプロイ完了: dub-ecosystem", body: "本番へのデプロイが完了しました。", audience: "admin", createdAt: "2026-08-02T03:00:00Z", publishedBroadcastId: null },
  { id: "ntfn_adm_0002", type: "release", title: "🎉 ガントチャートをメンバー公開しました", body: "タスクの期間・進捗・依存をタイムラインで確認できます。", audience: "admin", createdAt: "2026-08-02T02:30:00Z", publishedBroadcastId: null },
  { id: "ntfn_adm_0003", type: "feedback", title: "新しいフィードバック: 検索が遅い", body: "カテゴリ: idea\n送信ユーザー: usr_alice\n\n検索ページが重いです", audience: "admin", createdAt: "2026-08-02T02:00:00Z", publishedBroadcastId: null },
  // Extra rows so the genre filter (新機能 / システム) and bulk select-all are demonstrable.
  { id: "ntfn_adm_0004", type: "release", title: "🎉 メール添付ファイルに対応しました", body: "メールの送受信で添付ファイルを扱えるようになりました。", audience: "admin", createdAt: "2026-08-02T01:45:00Z", publishedBroadcastId: null },
  { id: "ntfn_adm_0005", type: "release", title: "🎉 使用量ダッシュボードを公開しました", body: "各サービスの無料枠の使用状況を確認できます。", audience: "admin", createdAt: "2026-08-02T01:30:00Z", publishedBroadcastId: null },
  { id: "ntfn_adm_0006", type: "deploy.deployment.status_changed", title: "デプロイ完了: fe2-app-shell", body: "SPA シェルの本番デプロイが完了しました。", audience: "admin", createdAt: "2026-08-02T01:15:00Z", publishedBroadcastId: null },
  { id: "ntfn_adm_0007", type: "feedback", title: "新しいフィードバック: 通知の一括操作がほしい", body: "カテゴリ: idea\n送信ユーザー: usr_bob\n\n大量に公開する時に一括操作がほしいです", audience: "admin", createdAt: "2026-08-02T01:00:00Z", publishedBroadcastId: null },
  // ⚙ → 問い合わせ (non-feedback kind) as the backend labels it.
  // 「権限を申請する」ボタン (kind=permission_request) から届く通知の見え方。
  { id: "ntfn_adm_0009", type: "feedback", title: "新しい権限の申請: 申請者: 一般メンバー 花子 アプリ: 運営メンバー 状況: 運営メンバーは閲覧のみの権限のため、作成・…", body: "種別: 権限の申請\n送信ユーザー: usr_member\n発生ページ: 運営メンバー\n\n申請者: 一般メンバー 花子 アプリ: 運営メンバー 状況: 運営メンバーは閲覧のみの権限のため、作成・編集・削除はできません。 希望する権限: 運営メンバーの編集", audience: "admin", createdAt: "2026-08-02T00:50:00Z", publishedBroadcastId: null },
  { id: "ntfn_adm_0008", type: "feedback", title: "新しい問い合わせ（名刺が切れた）: 希望枚数: 50枚", body: "種別: 名刺が切れた\n送信ユーザー: usr_alice\n発生ページ: ホーム\n\n希望枚数: 50枚", audience: "admin", createdAt: "2026-08-02T00:45:00Z", publishedBroadcastId: null },
];

// Demo POST /api/v1/feedback (⚙ → 問い合わせ): file it into the admin list the way the
// backend's in-app admin notification reads, so the round trip is visible in-session.
function recordInquiryDemo(body: notification.CreateFeedbackRequest | null): { id: string } {
  const id = `nfb_demo_${Date.now()}`;
  const kind = body?.kind ?? "feedback";
  const label = kind === "permission_request" ? "権限の申請" : (INQUIRY_KIND_SPECS.find((s) => s.kind === kind)?.label ?? kind);
  const message = (body?.message ?? "").replace(/\s+/g, " ").trim();
  const heading = kind === "feedback" || kind === "permission_request" ? label : `問い合わせ（${label}）`;
  const lines = [`種別: ${label}`];
  if (kind === "feedback") lines.push(`カテゴリ: ${body?.category ?? "other"}`);
  ADMIN_NOTIFICATIONS.unshift({
    id: `ntfn_adm_${id}`,
    type: "feedback",
    title: `新しい${heading}: ${message.slice(0, 60)}`,
    body: [...lines, `送信ユーザー: ${ME_ID}`, `発生ページ: ${body?.page?.name ?? "(不明)"}`, "", message].join("\n"),
    audience: "admin",
    createdAt: new Date().toISOString(),
    publishedBroadcastId: null,
  });
  return { id };
}

// Publish one admin notification to members (idempotent). Flips the source row to 公開済み
// in-session and fans a single members broadcast into the inbox. Returns null on an unknown
// id. Shared by the single + bulk (publish-batch) demo endpoints.
function publishAdminNotificationDemo(id: string): notification.PublishBroadcastResponse | null {
  const adminItem = ADMIN_NOTIFICATIONS.find((a) => a.id === id);
  if (!adminItem) return null;
  if (adminItem.publishedBroadcastId) {
    return { notificationId: adminItem.publishedBroadcastId, deduplicated: true, publishedBroadcastId: adminItem.publishedBroadcastId };
  }
  const broadcastId = `ntf_bcast_${Math.random().toString(36).slice(2, 8)}`;
  adminItem.publishedBroadcastId = broadcastId;
  NOTIFICATIONS.unshift({ id: broadcastId, type: adminItem.type, title: adminItem.title, body: adminItem.body, readAt: null, createdAt: new Date().toISOString(), resourceType: "notification", resourceId: adminItem.id });
  return { notificationId: broadcastId, deduplicated: false, publishedBroadcastId: broadcastId };
}

// Unpublish (retract) one admin notification's members broadcast (idempotent — the inverse
// of publishAdminNotificationDemo). Flips the source row back to unpublished in-session and
// removes the broadcast from the member inbox. Returns null on an unknown id; retracted=false
// when it was never published (no-op). Shared by the single + bulk (unpublish-batch) endpoints.
function unpublishAdminNotificationDemo(id: string): notification.UnpublishBroadcastResponse | null {
  const adminItem = ADMIN_NOTIFICATIONS.find((a) => a.id === id);
  if (!adminItem) return null;
  const broadcastId = adminItem.publishedBroadcastId;
  if (!broadcastId) return { notificationId: id, retracted: false, removedBroadcastId: null };
  adminItem.publishedBroadcastId = null;
  for (let i = NOTIFICATIONS.length - 1; i >= 0; i--) {
    const n = NOTIFICATIONS[i]!;
    if (n.id === broadcastId || (n.resourceType === "notification" && n.resourceId === adminItem.id)) {
      NOTIFICATIONS.splice(i, 1);
    }
  }
  return { notificationId: id, retracted: true, removedBroadcastId: broadcastId };
}

// ── mail ────────────────────────────────────────────────────────────────────
// Icons the demo's Dub users "set" in アカウント設定 (POST /mail/avatars resolves only these).
function demoPortrait(from: string, to: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="96" height="96" fill="url(#g)"/><circle cx="48" cy="38" r="17" fill="#ffffff" fill-opacity="0.92"/><path d="M16 96c4-20 17-31 32-31s28 11 32 31z" fill="#ffffff" fill-opacity="0.92"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
const DEMO_MAIL_AVATARS: Record<string, string> = {
  "demo@developershub.jp": demoPortrait("#2563eb", "#7c3aed"),
  "staff@developershub.jp": demoPortrait("#059669", "#0891b2"),
  "taro@developershub.jp": demoPortrait("#d97706", "#db2777"),
};
// Demo attachment blob store: attId -> bytes (download links serve real bytes in-session).
const DEMO_MAIL_BLOBS = new Map<string, { filename: string; contentType: string; bytes: Uint8Array }>();
function seedMailBlob(id: string, filename: string, contentType: string, text: string): mail.MailAttachment {
  const bytes = new TextEncoder().encode(text);
  DEMO_MAIL_BLOBS.set(id, { filename, contentType, bytes });
  return { id, filename, contentType, sizeBytes: bytes.byteLength };
}
// Seed an image attachment from base64 bytes so the reading pane can show a real inline
// thumbnail (Gmail-style) in the demo/E2E — images render inline, other files download.
function seedMailImageBlob(id: string, filename: string, contentType: string, base64: string): mail.MailAttachment {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  DEMO_MAIL_BLOBS.set(id, { filename, contentType, bytes });
  return { id, filename, contentType, sizeBytes: bytes.byteLength };
}
// A tiny (8x8) solid-blue PNG — enough to render a visible inline thumbnail in the demo.
const DEMO_PNG_8x8 =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFElEQVR4nGNkYPhfz0AEYBpVSF+FAP7pAv4prsMnAAAAAElFTkSuQmCC";

// Relative to page load so the reply nudge (3..14 days unanswered, read) is demoable:
// msg_3 sits in the window, msg_2 is too recent; msg_1 keeps its fixed (stale) date.
const daysAgoIso = (d: number): string => new Date(Date.now() - d * 86_400_000).toISOString();

const MAIL_LIST: mail.MailMessageListItem[] = [
  {
    id: "msg_1", messageId: "<m1@demo>", threadId: "thr_1", from: { email: "hanako@example.com", name: "山田 花子" },
    to: [{ email: "demo@developershub.jp" }], subject: "登壇のご相談", snippet: "カンファレンスでの登壇について相談させてください。",
    receivedAt: "2026-08-02T01:30:00Z", read: false, mine: true,
  },
  {
    id: "msg_2", messageId: "<m2@demo>", threadId: "thr_2", from: { email: "sponsor@acme.co.jp", name: "ACME株式会社" },
    to: [{ email: "demo@developershub.jp" }], subject: "スポンサー契約書の送付", snippet: "契約書を添付いたします。ご確認ください。",
    receivedAt: daysAgoIso(1), read: false, mine: true,
  },
  {
    id: "msg_3", messageId: "<m3@demo>", threadId: "thr_3", from: { email: "staff@developershub.jp", name: "運営スタッフ" },
    to: [{ email: "demo@developershub.jp" }], subject: "会場下見の日程", snippet: "来週の下見日程を共有します。",
    receivedAt: daysAgoIso(4), read: true, mine: true,
  },
  {
    // Received mail with Cc recipients (受信メールの CC 表示): the reading pane shows a Cc line.
    id: "msg_4", messageId: "<m4@demo>", threadId: "thr_4", from: { email: "kenji@example.com", name: "高橋 健二" },
    to: [{ email: "demo@developershub.jp" }],
    cc: [{ email: "yuki@example.com", name: "伊藤 由紀" }, { email: "office@example.net" }],
    subject: "懇親会会場の候補（CC共有）", snippet: "懇親会の会場候補を共有します。伊藤さんと事務局にも CC しています。",
    receivedAt: daysAgoIso(2), read: false, mine: true,
  },
  {
    // Promotional sender to try 送信者ブロック on in the preview (この送信者をブロック).
    id: "msg_5", messageId: "<m5@demo>", threadId: "thr_5", from: { email: "news@deals-mail.example", name: "お得情報配信" },
    to: [{ email: "demo@developershub.jp" }], subject: "【期間限定】今だけ全品50%オフのご案内", snippet: "いつもご利用ありがとうございます。今週末限定のセール情報をお届けします。",
    receivedAt: daysAgoIso(0.1), read: false, mine: true,
  },
];

const MAIL_DETAIL: Record<string, mail.MailMessageDetail> = {
  msg_1: {
    ...MAIL_LIST[0]!,
    textBody: "お世話になっております。山田です。\n\nカンファレンスでの登壇について相談させてください。テーマは『Cloudflare Workers 実践』を考えています。登壇資料のイメージ画像を添付します。\n\nよろしくお願いいたします。",
    attachments: [seedMailImageBlob("mailatt_demo_slide", "登壇イメージ.png", "image/png", DEMO_PNG_8x8)],
  },
  msg_2: {
    ...MAIL_LIST[1]!,
    textBody: "ACME株式会社の佐藤です。\n\nスポンサー契約書を送付いたします。ご確認のうえ、ご署名をお願いいたします。動画も添付しましたが容量が大きすぎたようです。",
    attachments: [
      seedMailBlob("mailatt_demo_contract", "スポンサー契約書.txt", "text/plain", "スポンサー契約書（デモ用サンプル）\n本契約は…"),
      // 改善#2: an over-ceiling attachment surfaces as a disabled chip with a reason,
      // instead of silently disappearing (no bytes stored; download would 409).
      { id: "mailatt_demo_big", filename: "会場紹介動画.mp4", contentType: "video/mp4", sizeBytes: 41943040, status: "dropped_too_large" },
    ],
  },
  msg_3: { ...MAIL_LIST[2]!, textBody: "運営スタッフです。来週火曜 14:00 から会場下見を予定しています。ご都合いかがでしょうか。" },
  msg_4: {
    ...MAIL_LIST[3]!,
    textBody: "高橋です。\n\n懇親会の会場候補を共有します。伊藤さんと事務局にも CC しています。\n\n1. 駅前のイタリアン（40名）\n2. 学内カフェテリア（60名）\n\nご意見をお願いします。",
    // 「宛先: 自分, 伊藤 由紀, … ▾」→ 詳細ダイアログ (返信先 / 送信元 / 署名元 / セキュリティ).
    headerMeta: {
      replyTo: [{ email: "kondankai@example.com", name: "懇親会幹事" }],
      deliveredTo: "demo@developershub.jp",
      mailedBy: "mail.example.com",
      signedBy: "example.com",
      tls: true,
    },
  },
};

MAIL_DETAIL.msg_5 = {
  ...MAIL_LIST[4]!,
  textBody: "いつもご利用ありがとうございます。\n\n今週末限定のセール情報をお届けします。全品50%オフ、送料無料キャンペーンも実施中です。\n\n配信停止はこちらから…",
};

// #899 絞り込み demo: more senders, the shared info@ mailbox (so 受信アドレス shows), older
// dates and file attachments, so every filter — and combinations — narrows to something.
MAIL_DETAIL.msg_7 = {
  id: "msg_7", messageId: "<m7@demo>", threadId: "thr_7", from: { email: "billing@globex.co.jp", name: "Globex 経理部" },
  to: [{ email: "info@developershub.jp" }], subject: "協賛金のご請求書（info@ 宛て）", snippet: "協賛金の請求書を添付します。",
  receivedAt: daysAgoIso(20), read: true, mine: true,
  textBody: "Globex 経理部です。\n\n協賛金の請求書を添付します。お手数ですがご確認ください。",
  headerMeta: { deliveredTo: "info@developershub.jp" },
  attachments: [seedMailBlob("mailatt_demo_invoice", "請求書.pdf", "application/pdf", "請求書（デモ用サンプル）")],
};
MAIL_DETAIL.msg_8 = {
  id: "msg_8", messageId: "<m8@demo>", threadId: "thr_8", from: { email: "hanako@example.com", name: "山田 花子" },
  to: [{ email: "demo@developershub.jp" }], cc: [{ email: "staff@developershub.jp", name: "運営スタッフ" }],
  subject: "登壇資料の差し替え", snippet: "先日の資料を一部差し替えました。",
  receivedAt: daysAgoIso(9), read: true, mine: true,
  textBody: "山田です。\n\n先日の登壇資料を一部差し替えました。運営スタッフの方にも共有しています。",
};
MAIL_DETAIL.msg_9 = {
  id: "msg_9", messageId: "<m9@demo>", threadId: "thr_9", from: { email: "kenji@example.com", name: "高橋 健二" },
  to: [{ email: "info@developershub.jp" }], subject: "参加者名簿（info@ 宛て）", snippet: "懇親会の参加者名簿を添付します。",
  receivedAt: daysAgoIso(35), read: false, mine: true,
  textBody: "高橋です。\n\n懇親会の参加者名簿を添付します。",
  headerMeta: { deliveredTo: "info@developershub.jp" },
  attachments: [seedMailBlob("mailatt_demo_roster", "参加者名簿.csv", "text/csv", "名前,所属\n高橋,KIT")],
};

// HTML mail: layout from the sender, an inline cid: image from its own attachments, a remote
// image that stays off until 画像を表示, plus markup the sanitizer has to take out.
const MSG_HTML: mail.MailMessageListItem = {
  id: "msg_html", messageId: "<mhtml@demo>", threadId: "thr_html", from: { email: "news@conf.example", name: "カンファレンス事務局" },
  to: [{ email: "demo@developershub.jp" }], subject: "【HTMLメール】カンファレンス開催のお知らせ",
  snippet: "今年のカンファレンスの開催概要をお知らせします。", receivedAt: daysAgoIso(0.02), read: false, mine: true,
};
MAIL_DETAIL.msg_html = {
  ...MSG_HTML,
  textBody: "今年のカンファレンスの開催概要をお知らせします。\n日程: 11月30日\n会場: 金沢工業大学",
  htmlBody:
    `<script>alert("xss")</script>` +
    `<form><input name="childNodes"><img src=x onerror="window.__mailXss=1"></form>` +
    `<form name="body"><input name="childNodes"><img src=x onerror="window.__mailXss=2"></form>` +
    `<form><input name="tagName"><input name="attributes"><img src=x onerror="window.__mailXss=3"></form>` +
    `<table width="100%" cellpadding="0" cellspacing="0" style="position:fixed; top:0; background-color:#f4f6fb"><tr><td align="center" style="padding:24px">` +
    `<img src="cid:logo@demo" alt="ロゴ" width="48" height="48">` +
    `<h1 style="color:#1a56db; font-size:22px" onclick="alert(1)">カンファレンス開催のお知らせ</h1>` +
    `<p style="color:#374151">今年のカンファレンスの開催概要をお知らせします。</p>` +
    `<table style="border-collapse:collapse"><tr><td style="padding:4px 12px; border:1px solid #d1d5db">日程</td><td style="padding:4px 12px; border:1px solid #d1d5db">11月30日</td></tr>` +
    `<tr><td style="padding:4px 12px; border:1px solid #d1d5db">会場</td><td style="padding:4px 12px; border:1px solid #d1d5db">金沢工業大学</td></tr></table>` +
    `<p><img src="https://placehold.co/480x120/png?text=Dub+Conference" alt="バナー" width="480"></p>` +
    `<p><a href="https://example.com/register" style="color:#fff; background-color:#1a56db; padding:8px 16px">参加登録</a> <a href="javascript:alert(1)">危険なリンク</a></p>` +
    `</td></tr></table>`,
  attachments: [{ ...seedMailImageBlob("mailatt_demo_logo", "logo.png", "image/png", DEMO_PNG_8x8), contentId: "logo@demo" }],
};

// Tricky-URL mail (ハイパーリンク表示の回帰確認用): long unbroken URLs, URLs glued to
// Japanese brackets/punctuation, query/fragment/percent-encoding, Gmail-style
// "label <url>" plain-text links and an angle-bracketed URL hard-wrapped across lines.
const MSG_LINKS: mail.MailMessageListItem = {
  id: "msg_6", messageId: "<m6@demo>", threadId: "thr_6", from: { email: "info@connpass.example", name: "イベント告知" },
  to: [{ email: "demo@developershub.jp" }], subject: "【リンク確認】参加登録URLと資料のご案内",
  snippet: "参加登録はこちら https://connpass.example/event/123456/registration/?utm_source=mail&utm_medium=email",
  receivedAt: daysAgoIso(0.05), read: false, mine: true,
};
MAIL_DETAIL.msg_6 = {
  ...MSG_LINKS,
  textBody: [
    "イベント運営チームです。参加登録URLと資料をお送りします。",
    "",
    "参加登録はこちら（https://connpass.example/event/123456/registration/?utm_source=mail&utm_medium=email）。",
    "資料「https://drive.example.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/view?usp=sharing」をご確認ください。",
    "",
    "会場マップ: https://maps.example.com/maps/place/%E9%87%91%E6%B2%A2%E5%B7%A5%E6%A5%AD%E5%A4%A7%E5%AD%A6/@36.5310,136.6270,17z/data=!3m1!4b1!4m6!3m5!1s0x5ff8333b2e7d0c4d:0x1234567890abcdef!8m2!3d36.531!4d136.627#map-section",
    "",
    "タイムテーブルの詳細<https://conf.example.jp/2026/timetable?day=1&track=A#session-42>",
    "Markdown形式: [申込フォーム](https://forms.example.com/apply?ref=mail&lang=ja) と [企業ページ](https://ja.wikipedia.org/wiki/Cloudflare_(企業))",
    "アンケート <https://forms.example.com/d/e/1FAIpQLSf0123456789abcdefghijklmnopqrstuvwxyz/viewform?usp=pp_url&entry.1=",
    "abc> へのご協力をお願いします。",
    "",
    "Wikipedia: https://ja.wikipedia.org/wiki/Cloudflare_(企業)、GitHub: https://github.com/KIT-DevelopersHub/dub-ecosystem/pull/752.",
    "",
    "よろしくお願いいたします。",
  ].join("\n"),
};

const MAIL_THREAD: Record<string, mail.MailThread> = {
  thr_6: { id: "thr_6", messages: [MAIL_DETAIL.msg_6!] },
  thr_1: { id: "thr_1", messages: [MAIL_DETAIL.msg_1!] },
  thr_2: { id: "thr_2", messages: [MAIL_DETAIL.msg_2!] },
  thr_3: { id: "thr_3", messages: [MAIL_DETAIL.msg_3!] },
  thr_4: { id: "thr_4", messages: [MAIL_DETAIL.msg_4!] },
  thr_5: { id: "thr_5", messages: [MAIL_DETAIL.msg_5!] },
  thr_7: { id: "thr_7", messages: [MAIL_DETAIL.msg_7!] },
  thr_8: { id: "thr_8", messages: [MAIL_DETAIL.msg_8!] },
  thr_9: { id: "thr_9", messages: [MAIL_DETAIL.msg_9!] },
};

// ── demo accounts (per-account mail scope) ────────────────────────────────────
// Two signed-in accounts so a viewer / the E2E can prove Gmail-style isolation in a
// real browser: each account sees ONLY its own inbox + sent mail. The active account
// is chosen by localStorage["dub_demo_account"] (email or id), read fresh on every
// request so a reload after switching accounts re-scopes everything. Default = the
// admin (usr_demo), so the existing single-account demo + E2E are unchanged.
export interface DemoAccount {
  id: string;
  displayName: string;
  email: string;
  permissions: identity.PermissionKey[];
  inbox: mail.MailMessageDetail[];
  /** Account ids whose inbox this account also reads: same-role sharing (mail:read_role_shared)
   *  and cross-role visibility (ロール管理 > メール > 別のロール宛てのメールも閲覧). */
  roleShareWith?: string[];
}

// Account B's inbox is a DISTINCT set (different sender/subject) so a screenshot makes
// the isolation obvious: none of account A's mail appears here, and vice versa.
const B_INBOX: mail.MailMessageDetail[] = [
  {
    id: "msg_b1", messageId: "<b1@demo>", threadId: "thr_b1",
    from: { email: "chair@example.org", name: "実行委員長" },
    to: [{ email: "taro@developershub.jp" }], subject: "委員会の議事録共有",
    snippet: "本日の運営委員会の議事録を共有します。", receivedAt: "2026-08-03T02:00:00Z", read: false,
    textBody: "佐藤さん\n\n本日の運営委員会の議事録を共有します。ご確認ください。",
  },
];

// スポンサー担当 colleague's inbox. The admin shares a role carrying mail:read_role_shared with
// this account, so these show up for the admin under 自分宛て以外 (mine=false) — the demo of
// role-shared mail visibility. Account B (佐藤) is NOT in the role, so isolation still holds.
const SPONSOR_INBOX: mail.MailMessageDetail[] = [
  {
    id: "msg_s1", messageId: "<s1@demo>", threadId: "thr_s1",
    from: { email: "pr@globex.co.jp", name: "Globex 広報部" },
    to: [{ email: "suzuki@developershub.jp", name: "鈴木 一郎" }], subject: "協賛プランのお見積り依頼",
    snippet: "ゴールドプランの協賛費用についてお見積りをお願いできますか。", receivedAt: "2026-08-02T03:00:00Z", read: false,
    textBody: "鈴木様\n\nGlobex 広報部です。ゴールドプランの協賛費用についてお見積りをお願いできますか。\n\nよろしくお願いいたします。",
  },
  {
    id: "msg_s2", messageId: "<s2@demo>", threadId: "thr_s2",
    from: { email: "events@initech.jp", name: "Initech イベント担当" },
    to: [{ email: "suzuki@developershub.jp", name: "鈴木 一郎" }], subject: "ブース出展の搬入時間について",
    snippet: "当日のブース搬入は何時から可能でしょうか。", receivedAt: "2026-07-31T06:30:00Z", read: true,
    textBody: "鈴木様\n\n当日のブース搬入は何時から可能でしょうか。台車の貸し出し有無も教えてください。",
  },
];

// 統括 (cross-role mail visibility): the 統括 role is set to also see the maintainer + member
// roles' inbound mail, so this account reads 佐藤 (maintainer) and 鈴木 (member) under
// 自分宛て以外 — one-way: neither of them sees the 統括 inbox. Open with ?demo_account=usr_lead.
const LEAD_INBOX: mail.MailMessageDetail[] = [
  {
    id: "msg_l1", messageId: "<l1@demo>", threadId: "thr_l1",
    from: { email: "office@kit.ac.jp", name: "大学 事務局" },
    to: [{ email: "lead@developershub.jp", name: "統括 山本" }], subject: "年度末の活動報告書の提出について",
    snippet: "活動報告書の提出期限は 3 月 10 日です。", receivedAt: "2026-08-04T01:00:00Z", read: false,
    textBody: "山本様\n\n活動報告書の提出期限は 3 月 10 日です。様式は添付のとおりです。",
  },
];

// Fixed archive address auto-CC'd on every send (mirrors the mail-gateway MAIL_ARCHIVE_CC
// behavior). Stored on the sent row like the gateway, but hidden from the read responses
// (hideArchiveCc) exactly as the gateway does — it is an internal mailbox, not a person.
const DEMO_ARCHIVE_CC = "archive@developershub.jp";
/** 共用アドレス the demo offers in compose (mirrors the 0027 seed for info@). */
const DEMO_SEND_AS: mail.MailSendAsOption[] = [
  { address: "info@developershub.jp", kind: "shared", displayName: "北陸ITカンファレンス 実行委員会", signature: "--\n北陸ITカンファレンス 実行委員会\ninfo@developershub.jp" },
  // A team mailing list the demo account belongs to (0024), named and signed after the team.
  { address: "design@developershub.jp", kind: "team_list", displayName: "デザインチーム", signature: "--\nデザインチーム\ndesign@developershub.jp" },
];

function hideArchiveCc<T extends { cc?: mail.MailAddress[] }>(item: T): T {
  if (!item.cc) return item;
  const { cc, ...rest } = item;
  const kept = cc.filter((a) => a.email.trim().toLowerCase() !== DEMO_ARCHIVE_CC);
  return (kept.length > 0 ? { ...rest, cc: kept } : rest) as T;
}

// Oversight account (info@): an INDIVIDUAL admin account holding mail:read_all, so it
// sees EVERY account's inbox + sent mail — the supervisor / archive view. Contrast with
// the two personal accounts above, which each see only their own mail.
const OVERSIGHT_PERMISSIONS: identity.PermissionKey[] = [...DEMO_PERMISSIONS, "mail:read_all"];

// A general MEMBER account (no dangerous permissions → not privileged) so a viewer /
// the E2E can prove the member release gate: only member-published apps (メール) are
// active in the launcher, every other app is greyed-out. mail:read is granted so the
// one published app actually opens; no *:admin / *:send etc. so isPrivilegedViewer()
// stays false and the gate applies.
const MEMBER_ACCOUNT_PERMISSIONS: identity.PermissionKey[] = [
  "identity:read",
  "event:read",
  "task:read",
  "file:read",
  "notif:inbox:self",
  "notif:prefs:self",
  "mail:read",
];

// チャット 編集 but NOT chat:manage_sections / chat:change_visibility (the default for every
// non-admin role): sees the org-wide sidebar sections without any organizing UI, and a
// channel's 公開範囲 without the switch. ?demo_account=usr_bob previews it.
const CHAT_EDITOR_PERMISSIONS: identity.PermissionKey[] = DEMO_PERMISSIONS.filter(
  (k) => k !== "chat:manage_sections" && k !== "chat:change_visibility",
);

// チャンネル作成の 3 択の見え方を ?demo_account= で確かめる用 (全権限 = usr_bob)。
const CHAT_CREATE_PUBLIC_PERMISSIONS: identity.PermissionKey[] = CHAT_EDITOR_PERMISSIONS.filter((k) => k !== "chat:create_private");
const CHAT_CREATE_NONE_PERMISSIONS: identity.PermissionKey[] = CHAT_CREATE_PUBLIC_PERMISSIONS.filter((k) => k !== "chat:create");

// 運営メンバーの範囲の見え方を ?demo_account= で確かめる用。
const MEMBERS_SCOPE_ORG_CHART_PERMISSIONS: identity.PermissionKey[] = DEMO_PERMISSIONS.filter((k) => !k.startsWith("members:"));
const MEMBERS_SCOPE_ROSTER_PERMISSIONS: identity.PermissionKey[] = DEMO_PERMISSIONS.filter((k) => !k.startsWith("members:mail_"));

// 一般メンバー相当で、運営メンバー / 参加届 / LP / 通知 だけ「閲覧」・他アプリは「無効」・管理者権限なし。
// 権限不足ダイアログ(+ 権限を申請する)の見え方を ?demo_account=usr_members_view で確かめる用。
const MEMBERS_VIEW_ONLY_APPS = ["members", "participation", "lp", "notifications"] as const;
const MEMBERS_VIEW_ONLY_PERMISSIONS: identity.PermissionKey[] = [
  ...MEMBER_ACCOUNT_PERMISSIONS,
  "members:roster_view",
  "infra:read", // LP管理 のルートが要求する
  ...MEMBERS_VIEW_ONLY_APPS.flatMap((id) => {
    const view = appRegistry.getApp(id)?.access.view;
    return view ? [view] : [];
  }),
];

// 人事: mail:admin + members:mail_edit はあるが、ロール管理の編集と identity:admin は無い。
// ?demo_account=usr_hr で参加届からの発行が出ること、usr_hr_before (新しい鍵なし) で出ないことを見る。
const HR_PERMISSIONS: identity.PermissionKey[] = DEMO_PERMISSIONS.filter((k) => k !== "identity:admin" && k !== "app:admin:edit");
const HR_BEFORE_PERMISSIONS: identity.PermissionKey[] = HR_PERMISSIONS.filter((k) => k !== "members:onboard_mail");

const DEMO_ACCOUNTS: DemoAccount[] = [
  { id: ME_ID, displayName: "デモ 管理者", email: "demo@developershub.jp", permissions: [...DEMO_PERMISSIONS, "mail:read_role_shared"], inbox: Object.values(MAIL_DETAIL).map((m) => ({ ...m })), roleShareWith: ["usr_sponsor"] },
  { id: "usr_bob", displayName: "佐藤 太郎", email: "taro@developershub.jp", permissions: CHAT_EDITOR_PERMISSIONS, inbox: B_INBOX.map((m) => ({ ...m })) },
  { id: "usr_super", displayName: "監督 (info@)", email: "info@developershub.jp", permissions: OVERSIGHT_PERMISSIONS, inbox: [] },
  { id: "usr_sponsor", displayName: "鈴木 一郎", email: "suzuki@developershub.jp", permissions: [...DEMO_PERMISSIONS, "mail:read_role_shared"], inbox: SPONSOR_INBOX.map((m) => ({ ...m })), roleShareWith: [ME_ID] },
  { id: "usr_member", displayName: "一般メンバー 花子", email: "hanako@developershub.jp", permissions: MEMBER_ACCOUNT_PERMISSIONS, inbox: [] },
  { id: "usr_scope_org", displayName: "範囲 組織図まで", email: "scope-org@developershub.jp", permissions: MEMBERS_SCOPE_ORG_CHART_PERMISSIONS, inbox: [] },
  { id: "usr_scope_roster", displayName: "範囲 メール名簿以外", email: "scope-roster@developershub.jp", permissions: MEMBERS_SCOPE_ROSTER_PERMISSIONS, inbox: [] },
  { id: "usr_members_view", displayName: "閲覧のみ 運営メンバー", email: "members-view@developershub.jp", permissions: MEMBERS_VIEW_ONLY_PERMISSIONS, inbox: [] },
  { id: "usr_chat_public", displayName: "作成 パブリックのみ", email: "chat-public@developershub.jp", permissions: CHAT_CREATE_PUBLIC_PERMISSIONS, inbox: [] },
  { id: "usr_chat_none", displayName: "作成 できない", email: "chat-none@developershub.jp", permissions: CHAT_CREATE_NONE_PERMISSIONS, inbox: [] },
  { id: "usr_hr", displayName: "人事 担当", email: "hr@developershub.jp", permissions: HR_PERMISSIONS, inbox: [] },
  { id: "usr_hr_before", displayName: "人事 (発行の鍵なし)", email: "hr-before@developershub.jp", permissions: HR_BEFORE_PERMISSIONS, inbox: [] },
  { id: "usr_lead", displayName: "統括 山本", email: "lead@developershub.jp", permissions: DEMO_PERMISSIONS, inbox: LEAD_INBOX.map((m) => ({ ...m })), roleShareWith: ["usr_bob", "usr_sponsor"] },
];

/** True when the account holds the mail:read_all oversight permission. */
function isOversight(a: DemoAccount): boolean {
  return a.permissions.includes("mail:read_all");
}

const DEMO_ACCOUNT_STORAGE_KEY = "dub_demo_account";

// ── 代理表示 (admin impersonation) — demo twin of auth-service + gateway ──────────
// sessionStorage (this tab only, like a session cookie). While set, every request is
// answered AS the subject (currentAccount) and /me names the real admin, exactly like the
// gateway; the shared deny list (@dub/types) refuses the same high-risk actions.
const DEMO_IMPERSONATION_KEY = "dub_demo_impersonation";

interface DemoImpersonation {
  actorId: string;
  subject: { id: string; displayName: string; email: string; permissions: identity.PermissionKey[] };
  startedAt: number;
  expiresAt: number;
}

function readImpersonation(): DemoImpersonation | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(DEMO_IMPERSONATION_KEY);
    if (!raw) return null;
    const imp = JSON.parse(raw) as DemoImpersonation;
    // Past the hard deadline it is over (the server would end it on the next refresh).
    if (Date.now() >= imp.expiresAt) {
      globalThis.sessionStorage?.removeItem(DEMO_IMPERSONATION_KEY);
      return null;
    }
    return imp;
  } catch {
    return null;
  }
}

function writeImpersonation(imp: DemoImpersonation | null): void {
  try {
    if (imp) globalThis.sessionStorage?.setItem(DEMO_IMPERSONATION_KEY, JSON.stringify(imp));
    else globalThis.sessionStorage?.removeItem(DEMO_IMPERSONATION_KEY);
  } catch {
    // storage blocked: impersonation simply cannot persist across the reload
  }
}

/** The account the request acts as: the impersonated member when 代理表示 is on. */
function currentAccount(): DemoAccount {
  const imp = readImpersonation();
  if (imp) {
    // Permissions are the ROSTER's (role-derived, captured at start) — what the member really
    // holds — even when the member is also a switcher persona; the persona keeps its inbox.
    const known = DEMO_ACCOUNTS.find((a) => a.id === imp.subject.id);
    return known ? { ...known, permissions: imp.subject.permissions } : { ...imp.subject, inbox: [] };
  }
  return signedInAccount();
}

/** The active demo account (localStorage-selected, default admin). Read per request. */
function signedInAccount(): DemoAccount {
  let key: string | null = null;
  try {
    // ?demo_account=<id|email> switches (and remembers) the account so a confirm link can
    // open the demo as a specific account without devtools.
    const fromUrl = new URLSearchParams(globalThis.location?.search ?? "").get("demo_account");
    if (fromUrl) globalThis.localStorage?.setItem(DEMO_ACCOUNT_STORAGE_KEY, fromUrl);
    key = globalThis.localStorage?.getItem(DEMO_ACCOUNT_STORAGE_KEY) ?? null;
  } catch {
    key = null;
  }
  if (key) {
    const match = DEMO_ACCOUNTS.find((a) => a.id === key || a.email === key);
    if (match) return match;
  }
  return DEMO_ACCOUNTS[0]!;
}

// ?driveSettings=edit|view|none on any demo URL sets the active account's level for Drive共有 の
// 「設定」 (remembered for the tab), so each level can be previewed without editing a role.
const DEMO_DRIVE_SETTINGS_KEY = "dub-demo:drive-settings";

function driveSettingsOverride(perms: identity.PermissionKey[]): identity.PermissionKey[] {
  if (typeof window === "undefined") return perms;
  let mode: string | null = new URLSearchParams(window.location.search).get("driveSettings");
  try {
    if (mode && ["edit", "view", "none"].includes(mode)) window.sessionStorage.setItem(DEMO_DRIVE_SETTINGS_KEY, mode);
    else mode = window.sessionStorage.getItem(DEMO_DRIVE_SETTINGS_KEY);
  } catch {
    // sessionStorage blocked: the URL value (if any) still applies to this load
  }
  if (mode !== "view" && mode !== "none") return perms;
  const rest = perms.filter((k) => k !== "drive:settings_view" && k !== "drive:settings_edit");
  return mode === "view" ? [...rest, "drive:settings_view"] : rest;
}

/** Debug-menu account list: every demo account, labelled by its effective role. */
function demoAccountsResponse(): authTypes.DemoAccountsResponse {
  const label = (a: DemoAccount): string =>
    isOversight(a) ? "admin（全メール閲覧）" : a.permissions.includes("identity:admin") ? "admin" : a.permissions.includes("mail:send") ? "maintainer 相当" : "member";
  return {
    accounts: DEMO_ACCOUNTS.map((a, i) => ({ email: a.email, userId: a.id, displayName: a.displayName, label: label(a), isDefault: i === 0 })),
  };
}

/** The /me session for the active account (drives RequireAuth + the shell header). */
function currentMe(): gateway.MeResponse {
  const a = currentAccount();
  const imp = readImpersonation();
  const actor = imp ? signedInAccount() : null;
  return {
    user: { id: a.id, displayName: a.displayName, avatarUrl: null, email: a.email },
    orgId: ORG,
    permissions: driveSettingsOverride(a.permissions),
    sessionExpiresAt: imp ? imp.expiresAt : Date.now() + 60 * 60 * 1000,
    ...(imp && actor
      ? { impersonation: { actor: { id: actor.id, displayName: actor.displayName, avatarUrl: null }, startedAt: imp.startedAt, expiresAt: imp.expiresAt } }
      : {}),
  };
}

// ── mail: stateful Inbox + Sent folders ───────────────────────────────────────
// A tiny in-session store so the mail folders behave end-to-end: received messages
// persist their read flag (opening one clears the unread badge on refetch), and a
// demo "send" is observable in the Sent folder (POST /mail/outbox → GET /mail/sent →
// GET /mail/sent/:id). Fresh per createDemoFetch() → a reload resets. No real mail
// leaves the browser (the demo banner says so).
function firstLine(text: string, max = 140): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? oneLine.slice(0, max) : oneLine;
}

const BULK_SENDERS: mail.MailAddress[] = [
  { email: "news@example.com", name: "お知らせ配信" },
  { email: "sale@shop-a.example", name: "ショップA セール情報" },
  { email: "weekly@mag.spam-b.example", name: "マガジンB 週刊号" },
];

function createMailStore() {
  // Per-account Inbox + Sent, mirroring the server's owner scope: each account sees ONLY
  // its own mail. received[accountId] is seeded (cloned) from the account's inbox so the
  // read flag can flip in-session; sent[accountId] starts empty. The active account is
  // resolved fresh on every request (currentAccount) so a reload after switching accounts
  // re-scopes every list. A message/thread/sent id owned by another account reads as 404.
  const received: Record<string, mail.MailMessageDetail[]> = {};
  let seq = 0;
  let attSeq = 0;
  const b64ToBytes = (b64: string): Uint8Array => {
    const bin = atob(b64.replace(/\s+/g, ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  function inboxOf(id: string): mail.MailMessageDetail[] {
    if (!received[id]) {
      const acct = DEMO_ACCOUNTS.find((a) => a.id === id);
      received[id] = [...(acct?.inbox ?? []).map((m) => ({ ...m })), ...bulkMail(id)];
    }
    return received[id]!;
  }
  // ?demo_mail_bulk=<n> appends n older read mails to the default account's inbox so list
  // paging (50/page) can be previewed. Opt-in: the normal demo inbox stays small.
  function bulkMail(id: string): mail.MailMessageDetail[] {
    if (id !== ME_ID) return [];
    let n = 0;
    try {
      n = Math.min(500, Number(new URLSearchParams(globalThis.location?.search ?? "").get("demo_mail_bulk") ?? 0) || 0);
    } catch {
      n = 0;
    }
    return Array.from({ length: n }, (_, i) =>
      // The OLDEST bulk mail (past page 1) carries a keyword only in its body, so server-side
      // search (?q=) can be tried in the demo: e.g. 「全力エージェンシー」 or 「ZR-2026-0042」.
      i === n - 1 && n > 50
        ? {
            id: `msg_bulk_${i + 1}`,
            messageId: `<bulk-${i + 1}@demo>`,
            threadId: `thr_bulk_${i + 1}`,
            from: { email: "info@zenryoku-agency.example", name: "全力エージェンシー" },
            to: [{ email: "demo@developershub.jp" }],
            subject: "お見積りのご案内",
            snippet: "いつもお世話になっております。先日ご相談いただいた件について",
            receivedAt: daysAgoIso(10 + i),
            read: true,
            textBody: `いつもお世話になっております。先日ご相談いただいた件について${"、詳細をご案内いたします".repeat(10)}。\n見積番号 ZR-2026-0042 をご確認ください。`,
          }
        : {
            id: `msg_bulk_${i + 1}`,
            messageId: `<bulk-${i + 1}@demo>`,
            threadId: `thr_bulk_${i + 1}`,
            // Every 3rd / 5th bulk mail comes from one of two promotional senders, so blocking
            // them (この送信者をブロック / ドメインごとブロック) can be tried against paging.
            from: BULK_SENDERS[i % 3 === 1 ? 1 : i % 5 === 2 ? 2 : 0]!,
            to: [{ email: "demo@developershub.jp" }],
            subject: `過去のお知らせ #${i + 1}`,
            snippet: `ページ送り確認用の過去メール（${i + 1}通目）です。`,
            receivedAt: daysAgoIso(10 + i),
            read: true,
            textBody: `ページ送り確認用の過去メール（${i + 1}通目）です。`,
          },
    );
  }
  // Gateway parity for ?q= (server-side search): case-insensitive substring over subject /
  // snippet / body / From / To / Cc (Sent: no From, never Bcc), applied before paging.
  function searchBy<T extends mail.MailMessageDetail | mail.MailSentDetail>(items: T[], url: URL): T[] {
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    if (!q) return items;
    const hit = (v: string | undefined) => (v ?? "").toLowerCase().includes(q);
    const addr = (a: mail.MailAddress | undefined) => !!a && (hit(a.name) || hit(a.email));
    return items.filter((m) => {
      const from = "receivedAt" in m ? m.from : undefined;
      return hit(m.subject) || hit(m.snippet) || hit(m.textBody) || addr(from) || m.to.some(addr) || (m.cc ?? []).some(addr);
    });
  }
  // Gateway parity for the #899 filters (services/mail-gateway/src/filters.ts): message-level
  // from / to / attachment / dates / mailbox, plus unread / starred per message on the plain
  // lists (the folder view applies those two per conversation instead).
  function filterBy<T extends mail.MailMessageDetail | mail.MailSentDetail>(items: T[], url: URL, perMessage: { readState: boolean; starredIds?: Set<string> }): T[] {
    const p = url.searchParams;
    const lc = (v: string | null) => v?.trim().toLowerCase() || null;
    const from = lc(p.get("from"));
    const to = lc(p.get("to"));
    const mailbox = lc(p.get("mailbox"));
    const after = p.get("after");
    const before = p.get("before");
    const unread = p.get("unread");
    const has = (list: mail.MailAddress[] | undefined, a: string) => (list ?? []).some((x) => x.email.toLowerCase() === a);
    const fileAttached = (m: T) => (m.attachments ?? []).some((a) => !(a.contentId && a.contentType.startsWith("image/")));
    return items.filter((m) => {
      const inbound = "receivedAt" in m;
      const at = inbound ? m.receivedAt : m.sentAt;
      const sender = (inbound ? m.from.email : m.from?.email ?? "").toLowerCase();
      if (from && sender !== from) return false;
      if (to && !has(m.to, to) && !has(m.cc, to)) return false;
      if (mailbox) {
        if (inbound) {
          const envelope = (m as mail.MailMessageDetail).headerMeta?.deliveredTo?.toLowerCase();
          if (envelope ? envelope !== mailbox : !has(m.to, mailbox)) return false;
        } else if (sender !== mailbox) return false;
      }
      if (p.get("hasAttachment") === "1" && !fileAttached(m)) return false;
      if (after && at < new Date(after).toISOString()) return false;
      if (before && at >= new Date(before).toISOString()) return false;
      if (perMessage.readState && unread !== null) {
        const read = inbound ? (m as mail.MailMessageDetail).read : true;
        if (read !== (unread === "0")) return false;
      }
      if (perMessage.starredIds && p.get("starred") === "1") {
        const keys = inbound ? [(m as mail.MailMessageDetail).threadId] : [m.id, ...((m as mail.MailSentDetail).threadId ? [(m as mail.MailSentDetail).threadId!] : [])];
        if (!keys.some((k) => perMessage.starredIds!.has(k))) return false;
      }
      return true;
    });
  }
  // Gateway parity: honour ?limit/&cursor (id cursor, newest first as stored) when a limit
  // is given; without one the whole list is returned as before.
  function pageBy<T extends { id: string }>(items: T[], url: URL): { items: T[]; nextCursor: string | null } {
    const limitRaw = url.searchParams.get("limit");
    if (limitRaw === null) return page(items);
    const limit = Math.max(1, Number(limitRaw) || 50);
    const cursor = url.searchParams.get("cursor");
    const start = cursor ? items.findIndex((it) => it.id === cursor) + 1 : 0;
    const slice = items.slice(start, start + limit);
    return { items: slice, nextCursor: start + limit < items.length ? (slice[slice.length - 1]?.id ?? null) : null };
  }
  // Mirrors the gateway's send-time resolveThreadId: a reply's In-Reply-To is matched
  // (angle brackets ignored) against received Message-Ids so the sent row carries the
  // conversation's threadId and folds into it; unknown refs fall back to the ref itself.
  const bare = (ref: string): string => ref.trim().replace(/^<|>$/g, "").trim();
  function replyThreadId(inReplyTo: string): string {
    const ref = bare(inReplyTo);
    const parent = DEMO_ACCOUNTS.flatMap((a) => inboxOf(a.id)).find((m) => m.messageId && bare(m.messageId) === ref);
    if (parent?.threadId) return parent.threadId;
    // A reply to one of OUR sends ("<sent id>@domain") joins that send's conversation.
    const local = ref.split("@")[0] ?? "";
    const ours = DEMO_ACCOUNTS.flatMap((a) => sentOf(a.id)).find((m) => m.id === local);
    return ours?.threadId ?? inReplyTo;
  }
  // Sent is PERSISTED per account (localStorage) so it survives a reload and stays
  // strictly account-scoped: a mail account A sent lives under A's key and is therefore
  // invisible when the shell reloads as account B. Read fresh on every request.
  const sentKey = (id: string): string => `dub_demo_sent_${id}`;
  function sentOf(id: string): mail.MailSentDetail[] {
    try {
      const raw = globalThis.localStorage?.getItem(sentKey(id));
      return raw ? (JSON.parse(raw) as mail.MailSentDetail[]) : [];
    } catch {
      return [];
    }
  }
  function saveSent(id: string, list: mail.MailSentDetail[]): void {
    try {
      globalThis.localStorage?.setItem(sentKey(id), JSON.stringify(list));
    } catch {
      /* storage unavailable — Sent is best-effort in the demo */
    }
  }

  // Scheduled sends (予約送信): persisted per account (localStorage), like Sent. The demo has
  // no cron, so `sweepDue` SIMULATES the gateway drain — any parked row whose scheduledAt has
  // passed is moved into Sent and dropped from the scheduled list. That lets a reviewer pick a
  // near time and watch the mail move 予約済み → 送信済み on the next refresh.
  // `parked` = the attachment bytes (base64) held until delivery — the demo stand-in for the
  // gateway's R2 park (migration 0020). Never returned by the API (stripped in `publicSched`).
  type DemoScheduled = mail.ScheduledSendDetail & { parked?: mail.MailAttachmentInput[] };
  const schedKey = (id: string): string => `dub_demo_scheduled_${id}`;
  function scheduledOf(id: string): DemoScheduled[] {
    try {
      const raw = globalThis.localStorage?.getItem(schedKey(id));
      return raw ? (JSON.parse(raw) as DemoScheduled[]) : [];
    } catch {
      return [];
    }
  }
  function saveScheduled(id: string, list: DemoScheduled[]): boolean {
    try {
      globalThis.localStorage?.setItem(schedKey(id), JSON.stringify(list));
      return true;
    } catch {
      return false; // storage unavailable / quota — callers that create rows must surface it
    }
  }
  function publicSched(s: DemoScheduled): mail.ScheduledSendDetail {
    const { parked, ...rest } = s;
    void parked;
    return rest;
  }
  function sweepDue(accountId: string): void {
    const list = scheduledOf(accountId);
    if (list.length === 0) return;
    const now = Date.now();
    const due = list.filter((s) => s.status === "scheduled" && Date.parse(s.scheduledAt) <= now);
    if (due.length === 0) return;
    const acct = DEMO_ACCOUNTS.find((a) => a.id === accountId);
    const sent = sentOf(accountId);
    for (const s of due) {
      const pmid = `<demo-${Date.now()}@developershub.jp>`;
      // Deliver the parked files: register their bytes under the ids the schedule listed so
      // the Sent copy downloads/previews exactly like an immediate send's attachments.
      const attachments: mail.MailAttachment[] = (s.parked ?? []).map((a, i) => {
        const attId = s.attachments?.[i]?.id ?? `mailatt_demo_${Date.now().toString(36)}_${attSeq++}`;
        const bytes = b64ToBytes(a.contentBase64);
        DEMO_MAIL_BLOBS.set(attId, { filename: a.filename, contentType: a.contentType, bytes });
        return { id: attId, filename: a.filename, contentType: a.contentType, sizeBytes: bytes.byteLength };
      });
      sent.unshift({
        id: `sent_demo_${Date.now().toString(36)}_${seq++}`,
        from: s.from ?? (acct ? { email: acct.email, name: acct.displayName } : undefined),
        to: s.to,
        ...(s.cc && s.cc.length > 0 ? { cc: s.cc } : {}),
        subject: s.subject,
        snippet: s.snippet ?? firstLine(s.textBody),
        sentAt: new Date().toISOString(),
        provider: "resend",
        providerMessageId: pmid,
        status: "sent",
        textBody: s.textBody,
        ...(s.htmlBody ? { htmlBody: s.htmlBody } : {}),
        ...(s.inReplyTo ? { threadId: replyThreadId(s.inReplyTo) } : {}),
        ...(s.bcc && s.bcc.length > 0 ? { bcc: s.bcc } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      } as mail.MailSentDetail);
    }
    saveSent(accountId, sent);
    saveScheduled(accountId, list.filter((s) => !due.includes(s)));
  }

  // Idempotency (x-dub-idempotency-key, scoped per account like the gateway): a repeated
  // submit returns the first send's ack instead of appending a second Sent row.
  const idemAcks = new Map<string, mail.SendMailResponse>();
  const draftsByAccount: Record<string, mail.MailDraft[]> = {};
  const templatesByAccount: Record<string, mail.MailTemplate[]> = {};

  function handle(method: string, pathname: string, url: URL, body: unknown, headers?: Headers): Response | null {
    // attachment download (messages|sent): stream the stored blob as a file.
    {
      const m = /^\/api\/v1\/mail\/(?:messages|sent|drafts)\/[^/]+\/attachments\/([^/]+)$/.exec(pathname);
      if (m && method === "GET") {
        const blob = DEMO_MAIL_BLOBS.get(decodeURIComponent(m[1]!));
        if (!blob) return notFound(`GET ${pathname}`);
        return new Response(blob.bytes as BodyInit, {
          status: 200,
          headers: { "content-type": blob.contentType, "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(blob.filename)}` },
        });
      }
    }
    const me = currentAccount();
    // Simulate the gateway drain: promote any now-due parked sends into Sent before we read.
    sweepDue(me.id);
    const outbox = sentOf(me.id);
    // Oversight (mail:read_all): the read views aggregate EVERY account's mail; personal
    // accounts stay scoped to their own. `readInbox` / `readSent` are the visible sets for
    // the current viewer. Writes (send / mark-read) still target the account they belong to.
    // Role sharing (mail:read_role_shared) adds the role-mates' inboxes. Every row carries
    // `mine` (true only for the viewer's own mail), re-stamped in place per request so the
    // same stored row (mark-read below) stays the one returned.
    const oversight = isOversight(me);
    const readable = oversight ? DEMO_ACCOUNTS : DEMO_ACCOUNTS.filter((a) => a.id === me.id || (me.roleShareWith ?? []).includes(a.id));
    const readInbox: mail.MailMessageDetail[] = readable.flatMap((a) => inboxOf(a.id).map((m) => Object.assign(m, { mine: a.id === me.id })));
    const readSent: mail.MailSentDetail[] = (oversight ? DEMO_ACCOUNTS.flatMap((a) => sentOf(a.id).map((m) => ({ ...m, mine: a.id === me.id }))) : outbox.map((m) => ({ ...m, mine: true })));

    // Sender block list (0021): the gateway flags (never filters) mail whose sender is on
    // the VIEWER's list. Copies only — the stored rows stay untouched, so unblocking restores.
    const isBlocked = demoBlockMatcher(loadBlocks());
    const stampBlocked = <T extends mail.MailMessageListItem>(m: T): T => (isBlocked(m.from.email) ? { ...m, blocked: true } : m);

    // received: list / detail / mark-read (read state persists in-session). Scoped to the
    // account, or every account under oversight (mail:read_all).
    // Folder views (gateway parity with GET /mail/messages?folder= + GET /mail/counts): paged by
    // CONVERSATION with blocked senders and this account's flags applied BEFORE the limit, so
    // every page is full. Same rules as services/mail-gateway/src/folders.ts.
    const folderThreads = (source: mail.MailMessageDetail[]) => {
      const flags = new Map(loadFlags().map((f) => [f.threadId, f]));
      const byThread = new Map<string, mail.MailMessageDetail[]>();
      for (const m of source) byThread.set(m.threadId, [...(byThread.get(m.threadId) ?? []), m]);
      return [...byThread.entries()].map(([threadId, msgs]) => {
        const f = flags.get(threadId);
        return {
          threadId,
          msgs,
          last: msgs.reduce((a, m) => (m.receivedAt > a ? m.receivedAt : a), ""),
          blocked: msgs.every((m) => isBlocked(m.from.email)),
          mine: msgs.some((m) => m.mine !== false),
          unread: msgs.some((m) => !m.read && m.mine !== false),
          starred: f?.starred ?? false,
          archived: f?.archived ?? false,
          trashed: f?.trashed ?? false,
          purged: f?.purged ?? false,
        };
      });
    };
    type FolderThread = ReturnType<typeof folderThreads>[number];
    const inView = (t: FolderThread, view: string): boolean => {
      if (t.purged) return false;
      const inbox = !t.trashed && !t.archived && !t.blocked;
      switch (view) {
        case "inbox":
          return inbox;
        case "mine":
          return inbox && t.mine;
        case "others":
          return inbox && !t.mine;
        case "starred":
          return !t.trashed && t.starred && !t.blocked;
        case "archive":
          return !t.trashed && t.archived && !t.blocked;
        case "trash":
          return t.trashed;
        case "blocked":
          return !t.trashed && t.blocked;
        default:
          return !t.trashed && !t.blocked; // all
      }
    };
    if (method === "GET" && pathname === "/api/v1/mail/counts") {
      const ts = folderThreads(readInbox);
      const views = ["inbox", "mine", "others", "starred", "archive", "trash", "blocked"] as const;
      const out = {} as mail.MailFolderCounts;
      for (const v of views) {
        const hit = ts.filter((t) => inView(t, v));
        out[v] = { total: hit.length, unread: v === "blocked" ? 0 : hit.filter((t) => t.unread).length };
      }
      return json(out);
    }
    if (method === "GET" && pathname === "/api/v1/mail/messages" && url.searchParams.get("folder")) {
      const view = url.searchParams.get("folder")!;
      const limit = Math.max(1, Number(url.searchParams.get("limit")) || 50);
      const cursor = url.searchParams.get("cursor");
      const unreadQ = url.searchParams.get("unread");
      const ts = folderThreads(filterBy(searchBy(readInbox, url), url, { readState: false }))
        .filter((t) => inView(t, view))
        .filter((t) => (unreadQ === null || t.unread === (unreadQ === "1")) && (url.searchParams.get("starred") !== "1" || t.starred))
        .sort((a, b) => b.last.localeCompare(a.last) || b.threadId.localeCompare(a.threadId));
      const start = cursor ? ts.findIndex((t) => t.threadId === cursor) + 1 : 0;
      const slice = ts.slice(start, start + limit);
      const items = slice.flatMap((t) =>
        t.msgs.map(({ textBody, htmlBody, ...li }) => {
          void textBody;
          void htmlBody;
          return stampBlocked(li);
        }),
      );
      return json({ items, nextCursor: start + limit < ts.length ? (slice.at(-1)?.threadId ?? null) : null, total: ts.length } satisfies mail.MailMessagePage);
    }
    if (method === "GET" && pathname === "/api/v1/mail/messages") {
      const starredIds = new Set(loadFlags().filter((f) => f.starred).map((f) => f.threadId));
      const items: mail.MailMessageListItem[] = filterBy(searchBy(readInbox, url), url, { readState: true, starredIds }).map(({ textBody, htmlBody, ...li }) => {
        void textBody;
        void htmlBody;
        return stampBlocked(li);
      });
      return json(pageBy(items, url));
    }
    {
      const m = /^\/api\/v1\/mail\/messages\/([^/]+)$/.exec(pathname);
      if (m && method === "GET") {
        const found = readInbox.find((r) => r.id === decodeURIComponent(m[1]!));
        return found ? json(stampBlocked(found)) : notFound(`GET ${pathname}`);
      }
    }
    // 既読 / 未読 for a selection: this account's own copies only, as on the gateway.
    if (method === "POST" && pathname === "/api/v1/mail/read-state") {
      const { ids, read } = body as mail.MailReadStateRequest;
      const own = new Set(ids);
      for (const r of inboxOf(me.id)) if (own.has(r.id)) r.read = read;
      return json({ updated: ids.length, read });
    }
    if (method === "POST" && pathname === "/api/v1/mail/bulk") {
      const { folder, action } = body as mail.MailBulkRequest;
      const hit = folderThreads(readInbox).filter((t) => inView(t, folder));
      if (action === "read" || action === "unread") {
        for (const t of hit) for (const m of t.msgs) if (m.mine !== false) m.read = action === "read";
      } else {
        const flags = new Map(loadFlags().map((f) => [f.threadId, f]));
        for (const t of hit) {
          const f = flags.get(t.threadId) ?? { threadId: t.threadId, starred: false, archived: false, trashed: false, purged: false, noReplyAt: null };
          flags.set(t.threadId, { ...f, ...(action === "archive" ? { archived: true } : { trashed: true }) });
        }
        saveFlags([...flags.values()]);
      }
      return json({ updated: hit.length });
    }
    // 共用アドレス (0027): every demo account may send as info@ (運営メンバー全員, like the real seed).
    if (pathname === "/api/v1/mail/send-as" && method === "GET") {
      return json({ items: [{ address: me.email.toLowerCase(), kind: "self" }, ...DEMO_SEND_AS.filter((o) => o.address !== me.email.toLowerCase())] } satisfies mail.MailSendAsList);
    }
    // 定型文 (#867): per-account, in-session; one sample so the picker is not empty in the demo.
    {
      const list = (templatesByAccount[me.id] ??= [
        { id: "tpl-demo-interview", title: "加入面談のご案内", subject: "【DevelopersHub】加入面談の日程について", body: "こんにちは、DevelopersHub 運営です。\n\n加入面談の候補日をお送りします。ご都合のよい日時をご返信ください。\n\nよろしくお願いいたします。", updatedAt: "2026-08-01T00:00:00.000Z" },
      ]);
      if (pathname === "/api/v1/mail/templates" && method === "GET") return json({ items: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) } satisfies mail.MailTemplateList);
      const one = /^\/api\/v1\/mail\/templates\/([^/]+)$/.exec(pathname);
      if (one && method === "PUT") {
        const id = decodeURIComponent(one[1]!);
        const saved: mail.MailTemplate = { ...(body as mail.MailTemplateInput), id, updatedAt: new Date().toISOString() };
        templatesByAccount[me.id] = [saved, ...list.filter((t) => t.id !== id)];
        return json(saved);
      }
      if (one && method === "DELETE") {
        templatesByAccount[me.id] = list.filter((t) => t.id !== decodeURIComponent(one[1]!));
        return json({ id: decodeURIComponent(one[1]!), deleted: true });
      }
    }
    // 下書き: per-account, in-session (a reload resets, like Sent).
    {
      const list = (draftsByAccount[me.id] ??= []);
      if (pathname === "/api/v1/mail/drafts" && method === "GET") return json({ items: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) });
      const one = /^\/api\/v1\/mail\/drafts\/([^/]+)$/.exec(pathname);
      if (one && method === "PUT") {
        const id = decodeURIComponent(one[1]!);
        const prev = list.find((d) => d.id === id);
        const saved: mail.MailDraft = { ...(body as mail.MailDraftInput), id, updatedAt: new Date().toISOString(), attachments: prev?.attachments ?? [] };
        draftsByAccount[me.id] = [saved, ...list.filter((d) => d.id !== id)];
        return json(saved);
      }
      if (one && method === "DELETE") {
        draftsByAccount[me.id] = list.filter((d) => d.id !== decodeURIComponent(one[1]!));
        return json({ deleted: true });
      }
      const files = /^\/api\/v1\/mail\/drafts\/([^/]+)\/attachments(?:\/([^/]+))?$/.exec(pathname);
      if (files && method !== "GET") {
        const draft = list.find((d) => d.id === decodeURIComponent(files[1]!));
        if (!draft) return notFound(`${method} ${pathname}`);
        if (method === "DELETE") {
          draft.attachments = draft.attachments.filter((a) => a.id !== decodeURIComponent(files[2] ?? ""));
          return json({ deleted: true });
        }
        const input = body as mail.MailAttachmentInput;
        const bytes = b64ToBytes(input.contentBase64);
        const attId = `mailatt_draft_${++attSeq}`;
        DEMO_MAIL_BLOBS.set(attId, { filename: input.filename, contentType: input.contentType, bytes });
        const meta: mail.MailAttachment = { id: attId, filename: input.filename, contentType: input.contentType, sizeBytes: bytes.byteLength };
        draft.attachments = [...draft.attachments, meta];
        return json(meta);
      }
    }
    if (method === "POST") {
      const m = /^\/api\/v1\/mail\/messages\/([^/]+)\/read$/.exec(pathname);
      if (m) {
        const found = readInbox.find((r) => r.id === decodeURIComponent(m[1]!));
        if (!found) return notFound(`POST ${pathname}`); // another account's message (no oversight) → 404
        found.read = true;
        return json({ read: true });
      }
    }
    // thread: this account's messages in the thread (every account's under oversight).
    {
      const m = /^\/api\/v1\/mail\/threads\/([^/]+)$/.exec(pathname);
      if (m && method === "GET") {
        const threadId = decodeURIComponent(m[1]!);
        const messages = readInbox.filter((r) => r.threadId === threadId).map(stampBlocked);
        return messages.length > 0 ? json({ id: threadId, messages } satisfies mail.MailThread) : notFound(`GET ${pathname}`);
      }
    }
    // sent: outbox append + list + detail — this account only
    if (method === "POST" && pathname === "/api/v1/mail/outbox") {
      const idemKey = headers?.get("x-dub-idempotency-key");
      const idemScoped = idemKey ? `${me.id}:${idemKey}` : null;
      const replay = idemScoped ? idemAcks.get(idemScoped) : undefined;
      if (replay) return json(replay);
      const req = (body ?? {}) as Partial<mail.SendMailRequest>;
      const id = `sent_demo_${Date.now().toString(36)}_${seq++}`;
      const sentAt = new Date().toISOString();
      const providerMessageId = `<demo-${Date.now()}@developershub.jp>`;
      const attachments: mail.MailAttachment[] = (req.attachments ?? []).map((a) => {
        const attId = `mailatt_demo_${Date.now().toString(36)}_${attSeq++}`;
        const bytes = b64ToBytes(a.contentBase64);
        DEMO_MAIL_BLOBS.set(attId, { filename: a.filename, contentType: a.contentType, bytes });
        return { id: attId, filename: a.filename, contentType: a.contentType, sizeBytes: bytes.byteLength };
      });
      // Auto-CC the archive address (dedup against To/Cc) — mirrors MAIL_ARCHIVE_CC.
      const sharedPick = DEMO_SEND_AS.find((o) => o.address === req.fromAddress);
      // Like the gateway: a From that is not the sender's own always Cc's the sender.
      const meLower = me.email.toLowerCase();
      const ccIn = req.cc ?? [];
      const baseCc = sharedPick && ![...(req.to ?? []), ...ccIn].some((a) => a.email?.trim().toLowerCase() === meLower) ? [...ccIn, { email: meLower }] : ccIn;
      const alreadyArchived = [...(req.to ?? []), ...baseCc].some((a) => a.email?.trim().toLowerCase() === DEMO_ARCHIVE_CC);
      const cc = alreadyArchived ? baseCc : [...baseCc, { email: DEMO_ARCHIVE_CC }];
      const sharedFrom = sharedPick;
      const detail: mail.MailSentDetail = {
        id,
        from: sharedFrom ? { email: sharedFrom.address, name: sharedFrom.displayName ?? sharedFrom.address } : { email: me.email, name: me.displayName },
        to: req.to ?? [],
        ...(cc.length > 0 ? { cc } : {}),
        subject: req.subject ?? "(件名なし)",
        snippet: firstLine(req.textBody ?? ""),
        sentAt,
        provider: "resend",
        providerMessageId,
        status: "sent",
        ...(req.inReplyTo ? { threadId: replyThreadId(req.inReplyTo) } : {}),
        textBody: req.textBody ?? "",
        ...(req.htmlBody ? { htmlBody: req.htmlBody } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      outbox.unshift(detail);
      saveSent(me.id, outbox);
      const res: mail.SendMailResponse = { messageId: providerMessageId, provider: "resend", acceptedAt: sentAt };
      if (idemScoped) idemAcks.set(idemScoped, res);
      return json(res);
    }
    if (method === "GET" && pathname === "/api/v1/mail/sent") {
      const starredIds = new Set(loadFlags().filter((f) => f.starred).map((f) => f.threadId));
      const items: mail.MailSentListItem[] = filterBy(searchBy(readSent, url), url, { readState: true, starredIds }).map(({ textBody, htmlBody, ...listItem }) => {
        void textBody;
        void htmlBody;
        return hideArchiveCc(listItem);
      });
      return json(pageBy(items, url));
    }
    if (method === "GET") {
      const m = /^\/api\/v1\/mail\/sent\/([^/]+)$/.exec(pathname);
      if (m) {
        const found = readSent.find((s) => s.id === decodeURIComponent(m[1]!));
        return found ? json(hideArchiveCc(found)) : notFound(`GET ${pathname}`);
      }
    }

    // ---- scheduled send (予約送信): park a future send + list/detail/edit/cancel. Scoped to
    // the account (every account under oversight). Delivery is SIMULATED by sweepDue above.
    if (method === "POST" && pathname === "/api/v1/mail/scheduled") {
      const req = (body ?? {}) as Partial<mail.ScheduleMailRequest>;
      const at = typeof req.scheduledAt === "string" ? Date.parse(req.scheduledAt) : NaN;
      if (Number.isNaN(at) || at <= Date.now()) {
        return json({ error: { code: "MAIL_INVALID_REQUEST", message: "scheduledAt must be in the future" } }, 400);
      }
      const parked = Array.isArray(req.attachments) ? req.attachments : [];
      const attMeta: mail.MailAttachment[] = parked.map((a) => ({
        id: `mailatt_demo_${Date.now().toString(36)}_${attSeq++}`,
        filename: a.filename,
        contentType: a.contentType,
        sizeBytes: b64ToBytes(a.contentBase64).byteLength,
      }));
      const id = `mailsch_demo_${Date.now().toString(36)}_${seq++}`;
      const nowIso = new Date().toISOString();
      const detail: DemoScheduled = {
        id,
        from: { email: me.email, name: me.displayName },
        to: req.to ?? [],
        ...(req.cc && req.cc.length > 0 ? { cc: req.cc } : {}),
        subject: req.subject ?? "(件名なし)",
        snippet: firstLine(req.textBody ?? ""),
        scheduledAt: new Date(at).toISOString(),
        createdAt: nowIso,
        status: "scheduled",
        ...(req.inReplyTo ? { inReplyTo: req.inReplyTo } : {}),
        ...(req.bcc && req.bcc.length > 0 ? { bcc: req.bcc } : {}),
        ...(attMeta.length > 0 ? { attachments: attMeta, parked } : {}),
        textBody: req.textBody ?? "",
        ...(req.htmlBody ? { htmlBody: req.htmlBody } : {}),
      };
      const list = scheduledOf(me.id);
      list.unshift(detail);
      if (!saveScheduled(me.id, list)) {
        return json({ error: { code: "MAIL_ATTACHMENT_NOT_STORED", message: "demo storage is full (attachments too large for the demo)" } }, 503);
      }
      return json({ id, scheduledAt: detail.scheduledAt, status: "scheduled" } satisfies mail.ScheduleMailResponse, 202);
    }
    if (method === "GET" && pathname === "/api/v1/mail/scheduled") {
      const all = oversight ? DEMO_ACCOUNTS.flatMap((a) => { sweepDue(a.id); return scheduledOf(a.id); }) : scheduledOf(me.id);
      const items: mail.ScheduledSendListItem[] = all
        .filter((s) => s.status === "scheduled")
        .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
        .map((s) => {
          const { textBody, htmlBody, bcc, ...li } = publicSched(s);
          void textBody;
          void htmlBody;
          void bcc;
          return li;
        });
      return json(page(items));
    }
    {
      const m = /^\/api\/v1\/mail\/scheduled\/([^/]+)$/.exec(pathname);
      if (m) {
        const id = decodeURIComponent(m[1]!);
        const list = scheduledOf(me.id);
        const idx = list.findIndex((s) => s.id === id);
        if (method === "GET") {
          return idx >= 0 ? json(publicSched(list[idx]!)) : notFound(`GET ${pathname}`);
        }
        if (method === "PATCH") {
          if (idx < 0) return notFound(`PATCH ${pathname}`);
          if (list[idx]!.status !== "scheduled") return json({ error: { code: "MAIL_INVALID_REQUEST", message: "no longer editable" } }, 409);
          const p = (body ?? {}) as Partial<mail.ScheduleMailPatch>;
          const cur = list[idx]!;
          if (p.to !== undefined) cur.to = p.to;
          if (p.cc !== undefined) cur.cc = p.cc;
          if (p.subject !== undefined) cur.subject = p.subject;
          if (p.textBody !== undefined) { cur.textBody = p.textBody; cur.snippet = firstLine(p.textBody); }
          if (p.htmlBody !== undefined) cur.htmlBody = p.htmlBody;
          if (p.scheduledAt !== undefined) cur.scheduledAt = p.scheduledAt;
          saveScheduled(me.id, list);
          return json(publicSched(cur));
        }
        if (method === "DELETE") {
          if (idx < 0) return notFound(`DELETE ${pathname}`);
          if (list[idx]!.status !== "scheduled") return json({ error: { code: "MAIL_INVALID_REQUEST", message: "no longer cancelable" } }, 409);
          saveScheduled(me.id, list.filter((s) => s.id !== id));
          return json({ id, status: "canceled" });
        }
      }
    }

    // 送信者アイコン: only Dub users (DEMO_MAIL_AVATARS) resolve; outside senders keep initials.
    if (method === "POST" && pathname === "/api/v1/mail/avatars") {
      const emails = Array.isArray((body as { emails?: unknown } | null)?.emails) ? (body as { emails: unknown[] }).emails : null;
      if (!emails) return validationFailed("emails is required");
      const avatars: Record<string, string> = {};
      for (const e of emails) {
        const key = typeof e === "string" ? e.trim().toLowerCase() : "";
        if (DEMO_MAIL_AVATARS[key]) avatars[key] = DEMO_MAIL_AVATARS[key];
      }
      return json({ avatars } satisfies mail.MailAvatarsResponse);
    }

    // 送信者ブロック (0021): per-account block list in localStorage, with the gateway's
    // validation (lowercase, no own address / org domain, cap) so the preview behaves alike.
    if (method === "GET" && pathname === "/api/v1/mail/blocks") {
      return json({ items: loadBlocks() });
    }
    if (method === "POST" && pathname === "/api/v1/mail/blocks") {
      const req = (body ?? {}) as Partial<mail.MailSenderBlockRequest>;
      const raw = typeof req.value === "string" ? req.value.trim().toLowerCase() : "";
      const kind: mail.MailSenderBlockKind = req.kind ?? (raw.includes("@") && !raw.startsWith("@") ? "address" : "domain");
      const value = kind === "domain" ? raw.slice(raw.lastIndexOf("@") + 1) : raw;
      const invalid = (msg: string) => json({ error: { code: "MAIL_INVALID_REQUEST", message: msg, retryable: false } }, 400);
      if (!value || (kind === "address" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) || (kind === "domain" && !value.includes("."))) return invalid("invalid address or domain");
      if (kind === "domain" && (value === "developershub.jp" || value.endsWith(".developershub.jp"))) return invalid("cannot block the organization domain");
      if (kind === "address" && value === me.email.toLowerCase()) return invalid("cannot block your own address");
      const list = loadBlocks();
      const existing = list.find((b) => b.value === value);
      if (existing) return json(existing);
      if (list.length >= mailValues.MAIL_SENDER_BLOCK_LIMIT) return json({ error: { code: "MAIL_BLOCK_LIMIT", message: "block list is full", retryable: false } }, 409);
      const created: mail.MailSenderBlock = { value, kind, createdAt: new Date().toISOString() };
      saveBlocks([created, ...list]);
      return json(created, 201);
    }
    if (method === "DELETE") {
      const m = /^\/api\/v1\/mail\/blocks\/([^/]+)$/.exec(pathname);
      if (m) {
        const value = decodeURIComponent(m[1]!).trim().toLowerCase().replace(/^@/, "");
        const list = loadBlocks();
        if (!list.some((b) => b.value === value)) return json({ error: { code: "MAIL_BLOCK_NOT_FOUND", message: `not blocked: ${value}`, retryable: false } }, 404);
        saveBlocks(list.filter((b) => b.value !== value));
        return json({ value, blocked: false });
      }
    }

    // 本人だけが読める受信箱 (T-914): the demo keeps the switch in memory only (no other
    // accounts read the demo mailbox, so it changes nothing else here).
    if (pathname === "/api/v1/mail/private-mailbox") {
      if (method === "PUT") {
        const enabled = (body as { enabled?: unknown } | null)?.enabled;
        if (typeof enabled !== "boolean") return json({ error: { code: "MAIL_INVALID_REQUEST", message: "enabled (boolean) required", retryable: false } }, 400);
        demoPrivateMailbox = enabled ? { enabled: true, since: demoPrivateMailbox.since ?? new Date().toISOString() } : { enabled: false, since: null };
      }
      return json(demoPrivateMailbox);
    }

    // Gmail への自動転送 (0023): per-account opt-in setting in localStorage. The demo has no
    // Cloudflare, so a pending address counts as "verified" DEMO_FORWARD_VERIFY_MS after it was
    // registered (stands in for clicking the verification link) — the next GET flips it.
    if (pathname === "/api/v1/mail/forward") {
      const fail = (code: string, message: string, status: number) => json({ error: { code, message, retryable: false } }, status);
      let cur = loadForward();
      if (cur && cur.status === "pending" && cur.requestedAt && Date.now() - Date.parse(cur.requestedAt) >= DEMO_FORWARD_VERIFY_MS) {
        cur = { ...cur, status: "verified", verifiedAt: new Date().toISOString(), active: cur.enabled };
        saveForward(cur);
      }
      if (method === "GET") return json(cur ?? demoForwardNone());
      if (method === "PUT") {
        const target = typeof (body as { target?: unknown } | null)?.target === "string" ? String((body as { target: string }).target).trim().toLowerCase() : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target) || target.endsWith("@developershub.jp")) return fail("MAIL_INVALID_REQUEST", "invalid target", 400);
        const next: mail.MailForwardSetting = { ...demoForwardNone(), target, status: "pending", enabled: true, requestedAt: new Date().toISOString() };
        saveForward(next);
        return json(next);
      }
      if (method === "PATCH") {
        if (!cur) return fail("MAIL_FORWARD_NOT_FOUND", "no forward address registered", 404);
        const enabled = (body as { enabled?: unknown } | null)?.enabled === true;
        const next = { ...cur, enabled, active: enabled && cur.status === "verified" };
        saveForward(next);
        return json(next);
      }
      if (method === "DELETE") {
        if (!cur) return fail("MAIL_FORWARD_NOT_FOUND", "no forward address registered", 404);
        saveForward(null);
        return json(demoForwardNone());
      }
    }

    // 改善#8: per-user thread flags (star/archive/trash), persisted in localStorage so they
    // SURVIVE a reload in the demo (mirrors the real gateway persisting them server-side).
    if (method === "GET" && pathname === "/api/v1/mail/flags") {
      return json({ items: loadFlags() });
    }
    if (method === "POST") {
      const m = /^\/api\/v1\/mail\/flags\/([^/]+)$/.exec(pathname);
      if (m) {
        const threadId = decodeURIComponent(m[1]!);
        const patch = (body ?? {}) as Partial<mail.MailThreadFlagsPatch>;
        const flags = loadFlags();
        const prev = flags.find((f) => f.threadId === threadId) ?? { threadId, starred: false, archived: false, trashed: false, purged: false, noReplyAt: null };
        const next: mail.MailThreadFlags = {
          threadId,
          starred: patch.starred ?? prev.starred,
          archived: patch.archived ?? prev.archived,
          trashed: patch.trashed ?? prev.trashed,
          // purged (完全に削除): per-user permanent hide. Mirrors the gateway — the mail row is
          // never removed; only THIS account's flag flips, so an admin/other account still sees it.
          purged: patch.purged ?? prev.purged ?? false,
          // 返信不要: true re-stamps now (like the gateway), false clears, absent keeps.
          noReplyAt: patch.noReply === undefined ? (prev.noReplyAt ?? null) : patch.noReply ? new Date().toISOString() : null,
        };
        saveFlags([...flags.filter((f) => f.threadId !== threadId), next]);
        return json(next);
      }
    }
    return null;
  }

  return { handle };
}

// Thread-flags persistence for the demo (localStorage; survives reload). SCOPED PER ACCOUNT
// (mirrors the gateway's per-owner_user_id flags): star/archive/trash/purge are each account's
// OWN view of a conversation. Without this, switching accounts would share flags and the
// per-user isolation of 完全に削除 (purge) — user purges, admin still sees it — could not be
// demonstrated. Key = base + ":" + active account id.
const FLAGS_KEY = "dub-demo-mail-flags";
function flagsKey(): string {
  return `${FLAGS_KEY}:${currentAccount().id}`;
}
function loadFlags(): mail.MailThreadFlags[] {
  try {
    const raw = globalThis.localStorage?.getItem(flagsKey());
    return raw ? (JSON.parse(raw) as mail.MailThreadFlags[]) : [];
  } catch {
    return [];
  }
}
function saveFlags(flags: mail.MailThreadFlags[]): void {
  try {
    globalThis.localStorage?.setItem(flagsKey(), JSON.stringify(flags));
  } catch {
    /* ignore */
  }
}

// Gmail への自動転送 for the demo (localStorage, per account).
const FORWARD_KEY = "dub-demo-mail-forward";
export const DEMO_FORWARD_VERIFY_MS = 5000;
function demoForwardNone(): mail.MailForwardSetting {
  return { target: null, status: "none", enabled: false, active: false, available: true, requestedAt: null, verifiedAt: null, lastResult: null, lastError: null, lastAt: null };
}
let demoPrivateMailbox: { enabled: boolean; since: string | null } = { enabled: false, since: null };

function loadForward(): mail.MailForwardSetting | null {
  try {
    const raw = globalThis.localStorage?.getItem(`${FORWARD_KEY}:${currentAccount().id}`);
    return raw ? (JSON.parse(raw) as mail.MailForwardSetting) : null;
  } catch {
    return null;
  }
}
function saveForward(v: mail.MailForwardSetting | null): void {
  try {
    if (v) globalThis.localStorage?.setItem(`${FORWARD_KEY}:${currentAccount().id}`, JSON.stringify(v));
    else globalThis.localStorage?.removeItem(`${FORWARD_KEY}:${currentAccount().id}`);
  } catch {
    /* ignore */
  }
}

// Sender block list for the demo (localStorage, per account — mirrors mail_sender_blocks'
// per-owner scope). Matching mirrors the gateway: exact address, or domain / parent domain.
const BLOCKS_KEY = "dub-demo-mail-blocks";
function loadBlocks(): mail.MailSenderBlock[] {
  try {
    const raw = globalThis.localStorage?.getItem(`${BLOCKS_KEY}:${currentAccount().id}`);
    return raw ? (JSON.parse(raw) as mail.MailSenderBlock[]) : [];
  } catch {
    return [];
  }
}
function saveBlocks(blocks: mail.MailSenderBlock[]): void {
  try {
    globalThis.localStorage?.setItem(`${BLOCKS_KEY}:${currentAccount().id}`, JSON.stringify(blocks));
  } catch {
    /* ignore */
  }
}
function demoBlockMatcher(blocks: readonly mail.MailSenderBlock[]): (email: string) => boolean {
  return (email) => {
    const e = email.trim().toLowerCase();
    if (blocks.some((b) => b.kind === "address" && b.value === e)) return true;
    let d = e.slice(e.lastIndexOf("@") + 1);
    while (d.includes(".")) {
      if (blocks.some((b) => b.kind === "domain" && b.value === d)) return true;
      d = d.slice(d.indexOf(".") + 1);
    }
    return false;
  };
}

// ── identity / roster (admin RBAC console) ────────────────────────────────────
// The admin console (FE7 @dub/admin-roster) is fully INTERACTIVE in the demo:
// permission-matrix edit, role add and user role assignment all persist in an
// in-session store (createRosterStore), so a viewer can toggle a role's
// permissions and save, create a new role, and assign it to a user end-to-end.
// Nothing leaves the browser. Roles are the 3 agreed tiers admin / maintainer /
// member (system, read-only) plus any custom role the viewer creates.
function isoNow(): string {
  return "2026-08-01T00:00:00Z";
}

// maintainer: broad operational write across the product, but NOT identity admin
// (cannot manage roles/users) — the middle tier between admin and member.
const MAINTAINER_PERMISSIONS: identity.PermissionKey[] = [
  "identity:read",
  "event:read",
  "event:write",
  "event:admin",
  "task:read",
  "task:write",
  "task:delete",
  "task:edit_all",
  "file:read",
  "file:write",
  "mail:read",
  "mail:send",
  "mail:admin",
  "chat:create",
  "chat:create_private",
  "chat:moderate",
  "github:read",
  "notif:send",
  // 通知 = 閲覧 like prod (identity 0004/0008) + 0028: receives 管理者向け + 全体 notifications.
  "app:notifications:view",
  "notif:inbox:self",
  "notif:prefs:self",
  "notif:broadcast_publish",
  "notif:admin",
  "notif:receive_admin",
  "notif:receive_all",
];
// 通知 = 閲覧 like prod; 0028 gives every 通知 role 「全体への通知を受け取る」.
const MEMBER_PERMISSIONS: identity.PermissionKey[] = [
  "identity:read",
  "event:read",
  "task:read",
  "app:notifications:view",
  "notif:inbox:self",
  "notif:prefs:self",
  "notif:receive_all",
];

// The roster carries `source` (Email Routing vs. 手動) — extra field over the frozen
// IdentityUser, read by FE7's RosterUser projection and its 種別 column / sort.
type DemoRosterUser = identity.IdentityUser & { source?: "manual" | "email-routing" };

// A fuller roster (12 rows) so the admin table's 一括選択・列ソート・件数サマリ・URLフィルタ
// (判断29 ①⑤⑧) are all visibly meaningful in the demo — varied 状態 / 種別 / ロール.
const SEED_USERS: DemoRosterUser[] = [
  { id: ME_ID, orgId: ORG, displayName: "デモ 管理者", email: "demo@developershub.jp", githubLogin: "demo", avatarUrl: null, status: "active", source: "manual", roleIds: ["role_admin"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_bob", orgId: ORG, displayName: "佐藤 太郎", email: "taro@developershub.jp", githubLogin: "taro", avatarUrl: null, status: "active", source: "manual", roleIds: ["role_maintainer"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_carol", orgId: ORG, displayName: "鈴木 一郎", email: "ichiro@developershub.jp", githubLogin: null, avatarUrl: null, status: "active", source: "email-routing", roleIds: ["role_member"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_dave", orgId: ORG, displayName: "田中 次郎", email: "jiro@developershub.jp", githubLogin: null, avatarUrl: null, status: "invited", source: "manual", roleIds: [], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_emi", orgId: ORG, displayName: "山田 恵美", email: "emi@developershub.jp", githubLogin: "emi-y", avatarUrl: null, status: "active", source: "email-routing", roleIds: ["role_maintainer"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_frank", orgId: ORG, displayName: "高橋 文人", email: "fumito@developershub.jp", githubLogin: null, avatarUrl: null, status: "active", source: "email-routing", roleIds: ["role_member"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_grace", orgId: ORG, displayName: "伊藤 佳", email: "kei@developershub.jp", githubLogin: "kei-i", avatarUrl: null, status: "invited", source: "manual", roleIds: [], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_hana", orgId: ORG, displayName: "渡辺 花", email: "hana@developershub.jp", githubLogin: null, avatarUrl: null, status: "active", source: "email-routing", roleIds: ["role_member"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_ken", orgId: ORG, displayName: "中村 健", email: "ken@developershub.jp", githubLogin: "ken-n", avatarUrl: null, status: "disabled", source: "manual", roleIds: [], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_lily", orgId: ORG, displayName: "小林 里", email: "ri@developershub.jp", githubLogin: null, avatarUrl: null, status: "active", source: "email-routing", roleIds: ["role_maintainer"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_lead", orgId: ORG, displayName: "統括 山本", email: "lead@developershub.jp", githubLogin: null, avatarUrl: null, status: "active", source: "manual", roleIds: ["role_lead"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_mana", orgId: ORG, displayName: "加藤 真名", email: "mana@developershub.jp", githubLogin: null, avatarUrl: null, status: "invited", source: "email-routing", roleIds: [], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_noa", orgId: ORG, displayName: "吉田 乃愛", email: "noa@developershub.jp", githubLogin: "noa-y", avatarUrl: null, status: "disabled", source: "email-routing", roleIds: [], createdAt: isoNow(), updatedAt: isoNow() },
  // Bulk Email Routing addresses so the 名簿 spans several 20-row pages in the demo.
  ...Array.from({ length: 30 }, (_, i): DemoRosterUser => {
    const n = String(i + 1).padStart(2, "0");
    return { id: `usr_mail${n}`, orgId: ORG, displayName: `メンバー ${n}`, email: `member${n}@developershub.jp`, githubLogin: null, avatarUrl: null, status: "active", source: "email-routing", roleIds: ["role_member"], createdAt: isoNow(), updatedAt: isoNow() };
  }),
];

// identity-roster's role DTO carries the cross-role mail visibility set (fe7 RoleView).
type DemoRole = identity.Role & { mailVisibleRoleIds: string[] };

const SEED_ROLES: DemoRole[] = [
  { id: "role_admin", orgId: ORG, name: "admin", permissions: DEMO_PERMISSIONS, isSystem: true, mailVisibleRoleIds: [] },
  { id: "role_maintainer", orgId: ORG, name: "maintainer", permissions: MAINTAINER_PERMISSIONS, isSystem: true, mailVisibleRoleIds: [] },
  { id: "role_member", orgId: ORG, name: "member", permissions: MEMBER_PERMISSIONS, isSystem: true, mailVisibleRoleIds: [] },
  // 統括: also reads the maintainer + member roles' inbound mail (メール > 詳細設定).
  { id: "role_lead", orgId: ORG, name: "統括", permissions: [...MEMBER_PERMISSIONS, "app:mail:view", "mail:read"], isSystem: false, mailVisibleRoleIds: ["role_maintainer", "role_member"] },
  // Prod-shaped extras so ロール管理's genre sections (運営 / チーム / 役職 / その他) all have rows.
  ...[
    ["role_ops_dev", "開発"],
    ["role_ops_dayof", "当日運営"],
    ["role_ops_sponsor", "スポンサー"],
    ["role_ops_legal", "法務会計"],
    ["role_auto_team_dev", "チーム: 開発チーム"],
    ["role_auto_team_pr", "チーム: 広報チーム"],
    ["role_auto_team_venue", "チーム: 会場チーム"],
    ["role_auto_position_member", "役職: Member"],
    ["role_auto_position_leader", "役職: Leader"],
    ["role_demo_commander_bot", "commander-bot"],
  ].map(([id, name]): DemoRole => ({ id: id!, orgId: ORG, name: name!, permissions: [...MEMBER_PERMISSIONS], isSystem: false, mailVisibleRoleIds: [] })),
];

// FE7's RoleAssignment (contracts/pending) — org-wide (resource fields null) here.
interface DemoRoleAssignment {
  id: string;
  userId: string;
  roleId: string;
  roleName: string;
  resourceType: "event" | null;
  resourceId: string | null;
  grantedBy: string;
  grantedAt: string;
}

const SEED_USER_ROLES: Record<string, DemoRoleAssignment[]> = {
  [ME_ID]: [{ id: "asg_1", userId: ME_ID, roleId: "role_admin", roleName: "admin", resourceType: null, resourceId: null, grantedBy: ME_ID, grantedAt: isoNow() }],
  usr_bob: [{ id: "asg_2", userId: "usr_bob", roleId: "role_maintainer", roleName: "maintainer", resourceType: null, resourceId: null, grantedBy: ME_ID, grantedAt: isoNow() }],
  usr_carol: [{ id: "asg_3", userId: "usr_carol", roleId: "role_member", roleName: "member", resourceType: null, resourceId: null, grantedBy: ME_ID, grantedAt: isoNow() }],
  usr_lead: [{ id: "asg_lead", userId: "usr_lead", roleId: "role_lead", roleName: "統括", resourceType: null, resourceId: null, grantedBy: ME_ID, grantedAt: isoNow() }],
};

// Change-history seed (FE7 変更履歴 tab shows identity.* actions).
const SEED_AUDITS: auditLog.AuditRecord[] = [
  { id: "aud_1", action: "identity.role.assigned", actorId: ME_ID, orgId: ORG, result: "success", resourceType: "user", resourceId: "usr_bob", details: { roleId: "role_maintainer" }, requestId: "req_1", occurredAt: isoNow(), recordedAt: isoNow() },
  { id: "aud_2", action: "identity.role.assigned", actorId: ME_ID, orgId: ORG, result: "success", resourceType: "user", resourceId: "usr_carol", details: { roleId: "role_member" }, requestId: "req_2", occurredAt: isoNow(), recordedAt: isoNow() },
];

// Email Routing (@developershub.jp) seed — managed addresses / forwarding rules.
const EMAIL_DOMAIN = "developershub.jp";
// Fixed forward target for every issued address: the mail Worker (the roster no longer
// asks the admin to pick a destination — inbound always routes to the mail app).
const MAIL_WORKER_DESTINATION = "mail-gateway (Worker)";
interface DemoEmailAddress {
  id: string;
  localPart: string;
  address: string;
  destination: string;
  enabled: boolean;
  createdAt: string;
}
const SEED_EMAIL_ADDRESSES: DemoEmailAddress[] = [
  { id: "eml_info", localPart: "info", address: `info@${EMAIL_DOMAIN}`, destination: "staff@example.com", enabled: true, createdAt: isoNow() },
  { id: "eml_support", localPart: "support", address: `support@${EMAIL_DOMAIN}`, destination: "help@example.com", enabled: true, createdAt: isoNow() },
  { id: "eml_press", localPart: "press", address: `press@${EMAIL_DOMAIN}`, destination: "pr@example.com", enabled: true, createdAt: isoNow() },
  { id: "eml_noreply", localPart: "noreply", address: `noreply@${EMAIL_DOMAIN}`, destination: "void@example.com", enabled: false, createdAt: isoNow() },
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOCALPART_RE = /^[a-z0-9._-]+$/;

/** A normalized error envelope so the api-client surfaces a meaningful message. */
function problem(code: string, message: string, status: number, details?: unknown): Response {
  const body: ErrorResponse = { error: { code, message, retryable: false, ...(details !== undefined ? { details } : {}) } };
  return json(body, status);
}

/** In-session, mutable roster store powering the interactive admin console.
 *  A fresh store per createDemoFetch() call → tests get isolated state and a
 *  page reload resets the demo. Mirrors the identity-roster contract surface
 *  (GET/POST/PATCH/DELETE identity/roles + users + assignments, audit, mail). */
function createRosterStore() {
  const roles: DemoRole[] = SEED_ROLES.map((r) => ({ ...r, permissions: [...r.permissions], mailVisibleRoleIds: [...r.mailVisibleRoleIds] }));
  const users: DemoRosterUser[] = SEED_USERS.map((u) => ({ ...u, roleIds: [...u.roleIds] }));
  const assignments: Record<string, DemoRoleAssignment[]> = {};
  for (const [k, v] of Object.entries(SEED_USER_ROLES)) assignments[k] = v.map((a) => ({ ...a }));
  const audits: auditLog.AuditRecord[] = SEED_AUDITS.map((a) => ({ ...a }));
  const emails: DemoEmailAddress[] = SEED_EMAIL_ADDRESSES.map((a) => ({ ...a }));
  let teamLists: mail.MailTeamList[] = [];

  const rid = (prefix: string): string => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
  const summaries = (): identity.UserSummary[] => users.map((u) => ({ id: u.id, displayName: u.displayName, avatarUrl: u.avatarUrl }));
  const detail = (u: identity.IdentityUser): identity.IdentityUserDetail => ({
    ...u,
    permissions: [...new Set(roles.filter((r) => u.roleIds.includes(r.id)).flatMap((r) => r.permissions))],
  });
  function audit(action: string, resourceType: string, resourceId: string, details: Record<string, unknown>): void {
    const ts = new Date().toISOString();
    audits.unshift({ id: rid("aud"), action, actorId: ME_ID, orgId: ORG, result: "success", resourceType, resourceId, details, requestId: rid("req"), occurredAt: ts, recordedAt: ts });
  }

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    const seg = (re: RegExp): string | null => {
      const m = re.exec(pathname);
      return m ? decodeURIComponent(m[1]!) : null;
    };

    if (method === "GET") {
      if (pathname === "/api/v1/identity/users") {
        // FE3/FE6 resolve display names via ?ids=; roster lists the full set.
        if (url.searchParams.has("ids")) return json(page(summaries()));
        // Roster filtering (mirrors identity-roster + the standalone mock): the FE7
        // 名簿 sends status / q so the count summary「X件中Y件」and URL-saved filters
        // actually narrow the list in the demo.
        let list = users;
        const status = url.searchParams.get("status");
        if (status) list = list.filter((u) => u.status === status);
        const q = url.searchParams.get("q");
        if (q) list = list.filter((u) => u.displayName.includes(q) || u.email.includes(q));
        return json(page(list));
      }
      {
        const id = seg(/^\/api\/v1\/identity\/users\/([^/]+)\/roles$/);
        if (id) return json(assignments[id] ?? []);
      }
      {
        const id = seg(/^\/api\/v1\/identity\/users\/([^/]+)$/);
        if (id) {
          const u = users.find((x) => x.id === id);
          return u ? json(detail(u)) : problem("NOT_FOUND", "user not found", 404);
        }
      }
      if (pathname === "/api/v1/identity/roles") {
        return json(page(roles.map((r) => ({ ...r, memberCount: users.filter((u) => u.roleIds.includes(r.id)).length }))));
      }
      // 通知管理「誰に届くか」: derived from the LIVE demo roles, so toggling 「管理者向け通知を
      // 受け取る」 in ロール管理 changes this summary in the same session (mirrors identity
      // GET /internal/permission-holders behind notification GET /audiences).
      if (pathname === "/api/v1/notifications/audiences") {
        const active = users.filter((u) => u.status === "active");
        const items: notification.AudienceSummary[] = notificationValues.RECEIVE_AUDIENCES.map((def) => {
          const holding = roles.filter((r) => (r.permissions as string[]).includes(def.permission));
          const ids = new Set(holding.flatMap((r) => users.filter((u) => u.roleIds.includes(r.id)).map((u) => u.id)));
          return {
            ...def,
            roles: holding.map((r) => ({ id: r.id, name: r.name, memberCount: users.filter((u) => u.roleIds.includes(r.id)).length })),
            recipientCount: active.filter((u) => ids.has(u.id)).length,
          };
        });
        return json({ items } satisfies notification.ListAudiencesResponse);
      }
      if (pathname === "/api/v1/identity/permissions/catalog") return json(identityValues.PERMISSION_CATALOG);
      if (pathname === "/api/v1/audit/logs") {
        const action = url.searchParams.get("action") ?? "identity.";
        return json(page(audits.filter((a) => a.action.startsWith(action))));
      }
      if (pathname === "/api/v1/mail/status") {
        return json({ service: "mail-gateway", provider: "resend", rateLimit: { active: false, cooldownSec: 60 } });
      }
      // 発行済み受信アドレス一覧（メール名簿の「発行済みアドレス」ダイアログ）。バックエンドの
      // /issued-addresses（zone ルール由来）に合わせる。旧 /addresses（アカウント送信先）はもう
      // フロントから呼ばれない。
      if (pathname === "/api/v1/mail/admin/email-routing/issued-addresses") return json(page(emails));
      if (pathname === "/api/v1/mail/admin/lists") return json({ items: teamLists });
      // 名簿同期のソース: 受信アドレス（address/destination/enabled）。sync/preview がまず取得する。
      if (pathname === "/api/v1/mail/admin/email-routing/roster-addresses") {
        return json({ items: emails.map((a) => ({ address: a.address, destination: a.destination, enabled: a.enabled })) });
      }
      return null;
    }

    if (method === "POST") {
      if (pathname === "/api/v1/identity/roles") {
        const req = body as { name?: string; permissions?: identity.PermissionKey[]; mailVisibleRoleIds?: string[] };
        if (!req?.name?.trim()) return problem("VALIDATION_FAILED", "ロール名を入力してください", 400, [{ field: "name", reason: "required" }]);
        if (roles.some((r) => r.name === req.name)) return problem("CONFLICT", "同名のロールが既に存在します", 409);
        const role: DemoRole = { id: rid("role"), orgId: ORG, name: req.name.trim(), permissions: req.permissions ?? [], isSystem: false, mailVisibleRoleIds: req.mailVisibleRoleIds ?? [] };
        roles.push(role);
        audit("identity.role.created", "role", role.id, { name: role.name, permissions: role.permissions.length });
        return json(role);
      }
      {
        const userId = seg(/^\/api\/v1\/identity\/users\/([^/]+)\/roles$/);
        if (userId) {
          const req = body as { roleId?: string; resourceType?: "event"; resourceId?: string };
          const role = roles.find((r) => r.id === req?.roleId);
          if (!role) return problem("VALIDATION_FAILED", "不明なロールです", 400, [{ field: "roleId", reason: "not_found" }]);
          const list = assignments[userId] ?? (assignments[userId] = []);
          if (list.some((a) => a.roleId === role.id && a.resourceId === (req.resourceId ?? null))) {
            return problem("CONFLICT", "このロールは既に付与されています", 409);
          }
          const asg: DemoRoleAssignment = { id: rid("asg"), userId, roleId: role.id, roleName: role.name, resourceType: req.resourceType ?? null, resourceId: req.resourceId ?? null, grantedBy: ME_ID, grantedAt: new Date().toISOString() };
          list.push(asg);
          const u = users.find((x) => x.id === userId);
          if (u && !u.roleIds.includes(role.id)) u.roleIds.push(role.id);
          audit("identity.role.assigned", "user", userId, { roleId: role.id });
          return json(asg);
        }
      }
      if (pathname === "/api/v1/identity/users/invite") {
        const req = body as { email?: string; displayName?: string; roleIds?: string[] };
        if (!EMAIL_RE.test(req?.email ?? "")) return problem("VALIDATION_FAILED", "メール形式が不正です", 400, [{ field: "email", reason: "format" }]);
        if (users.some((u) => u.email === req.email)) return problem("CONFLICT", "既に登録済みのメールです", 409);
        const user: identity.IdentityUser = { id: rid("usr"), orgId: ORG, displayName: req.displayName ?? req.email!, email: req.email!, githubLogin: null, avatarUrl: null, status: "invited", roleIds: req.roleIds ?? [], createdAt: isoNow(), updatedAt: new Date().toISOString() };
        users.push(user);
        audit("identity.user.provisioned", "user", user.id, { email: user.email });
        // 実 identity-roster と同じ { user } 形 (InviteUserResponse)。
        return json({ user }, 201);
      }
      if (pathname === "/api/v1/mail/admin/lists") {
        const req = body as mail.MailTeamListCreateRequest;
        const localPart = req?.localPart?.trim().toLowerCase() ?? "";
        if (!LOCALPART_RE.test(localPart)) return problem("VALIDATION_FAILED", "ローカル部が不正です（英小文字・数字・.\_- のみ）", 400, [{ field: "localPart", reason: "format" }]);
        if (emails.some((a) => a.localPart === localPart) || teamLists.some((l) => l.localPart === localPart)) return problem("CONFLICT", "このアドレスは既に使われています", 409);
        const list: mail.MailTeamList = { id: rid("list"), address: `${localPart}@${EMAIL_DOMAIN}`, localPart, teamId: req.teamId, createdAt: new Date().toISOString() };
        teamLists.push(list);
        return json(list);
      }
      if (pathname === "/api/v1/mail/admin/email-routing/issued-addresses") {
        const req = body as { localPart?: string };
        const localPart = req?.localPart?.trim().toLowerCase() ?? "";
        if (!LOCALPART_RE.test(localPart)) return problem("VALIDATION_FAILED", "ローカル部が不正です（英小文字・数字・.\_- のみ）", 400, [{ field: "localPart", reason: "format" }]);
        if (emails.some((a) => a.localPart === localPart)) return problem("CONFLICT", "同名のアドレスが既に存在します", 409);
        // Forward target is fixed to the mail Worker — the caller no longer supplies one.
        const addr: DemoEmailAddress = { id: rid("eml"), localPart, address: `${localPart}@${EMAIL_DOMAIN}`, destination: MAIL_WORKER_DESTINATION, enabled: true, createdAt: new Date().toISOString() };
        emails.push(addr);
        return json(addr);
      }
      return null;
    }

    if (method === "PATCH") {
      {
        const id = seg(/^\/api\/v1\/identity\/roles\/([^/]+)$/);
        if (id) {
          const role = roles.find((r) => r.id === id);
          if (!role) return problem("NOT_FOUND", "role not found", 404);
          if (role.isSystem) return problem("CONFLICT", "システムロールは編集できません", 409);
          const req = body as { name?: string; permissions?: identity.PermissionKey[]; mailVisibleRoleIds?: string[] };
          if (req?.name !== undefined) role.name = req.name;
          if (req?.permissions !== undefined) role.permissions = req.permissions;
          if (req?.mailVisibleRoleIds !== undefined) {
            if (req.mailVisibleRoleIds.some((t) => t === role.id || !roles.some((r) => r.id === t))) {
              return problem("VALIDATION_FAILED", "閲覧対象のロールが不正です", 400, [{ field: "mailVisibleRoleIds", reason: "invalid" }]);
            }
            role.mailVisibleRoleIds = [...req.mailVisibleRoleIds].sort();
          }
          audit("identity.role.updated", "role", role.id, { permissions: role.permissions.length });
          return json(role);
        }
      }
      {
        const id = seg(/^\/api\/v1\/identity\/users\/([^/]+)$/);
        if (id) {
          const u = users.find((x) => x.id === id);
          if (!u) return problem("NOT_FOUND", "user not found", 404);
          const req = body as Partial<identity.IdentityUser>;
          Object.assign(u, req, { updatedAt: new Date().toISOString() });
          audit("identity.user.updated", "user", u.id, {});
          return json(u);
        }
      }
      {
        const id = seg(/^\/api\/v1\/mail\/admin\/email-routing\/issued-addresses\/([^/]+)$/);
        if (id) {
          const addr = emails.find((a) => a.id === id);
          if (!addr) return problem("NOT_FOUND", "address not found", 404);
          const req = body as { enabled?: boolean; destination?: string };
          if (req?.destination !== undefined) {
            if (!EMAIL_RE.test(req.destination)) return problem("VALIDATION_FAILED", "転送先のメール形式が不正です", 400, [{ field: "destination", reason: "format" }]);
            addr.destination = req.destination;
          }
          if (req?.enabled !== undefined) addr.enabled = req.enabled;
          return json(addr);
        }
      }
      return null;
    }

    if (method === "DELETE") {
      {
        const id = seg(/^\/api\/v1\/identity\/roles\/([^/]+)$/);
        if (id) {
          const role = roles.find((r) => r.id === id);
          if (!role) return problem("NOT_FOUND", "role not found", 404);
          if (role.isSystem) return problem("CONFLICT", "システムロールは削除できません", 409);
          roles.splice(roles.indexOf(role), 1);
          for (const r of roles) r.mailVisibleRoleIds = r.mailVisibleRoleIds.filter((t) => t !== role.id);
          for (const u of users) u.roleIds = u.roleIds.filter((t) => t !== role.id);
          audit("identity.role.deleted", "role", role.id, { name: role.name });
          return json(null, 204);
        }
      }
      {
        const m = /^\/api\/v1\/identity\/users\/([^/]+)\/roles\/([^/]+)$/.exec(pathname);
        if (m) {
          const userId = decodeURIComponent(m[1]!);
          const asgId = decodeURIComponent(m[2]!);
          const list = assignments[userId] ?? [];
          const removed = list.find((a) => a.id === asgId);
          assignments[userId] = list.filter((a) => a.id !== asgId);
          if (removed) {
            const u = users.find((x) => x.id === userId);
            if (u && !(assignments[userId] ?? []).some((a) => a.roleId === removed.roleId)) {
              u.roleIds = u.roleIds.filter((r) => r !== removed.roleId);
            }
            audit("identity.role.revoked", "user", userId, { assignmentId: asgId });
          }
          return json(null, 204);
        }
      }
      {
        const listId = seg(/^\/api\/v1\/mail\/admin\/lists\/([^/]+)$/);
        if (listId) {
          teamLists = teamLists.filter((l) => l.id !== listId);
          return json({ id: listId });
        }
        const id = seg(/^\/api\/v1\/mail\/admin\/email-routing\/issued-addresses\/([^/]+)$/);
        if (id) {
          const idx = emails.findIndex((a) => a.id === id);
          if (idx >= 0) emails.splice(idx, 1);
          return json(null, 204);
        }
      }
      return null;
    }

    return null;
  }

  // Slack import (チャンネル取り込み) creates disabled placeholder users for bots /
  // unmatched authors, exactly like the real importer writes identity_users.
  function addUsers(list: { id: string; displayName: string }[]): void {
    for (const u of list) {
      if (users.some((x) => x.id === u.id)) continue;
      users.push({ id: u.id, orgId: ORG, displayName: u.displayName, email: `${u.id}@slack-import.invalid`, githubLogin: null, avatarUrl: null, status: "disabled", source: "manual", roleIds: [], createdAt: isoNow(), updatedAt: isoNow() });
    }
  }

  /** Login account by id (アカウント発行メールの CC 解決用). */
  function findUser(id: string): DemoRosterUser | undefined {
    return users.find((u) => u.id === id);
  }

  /** 参加届からの発行 (gateway onboard-account の demo 版): アドレス + 招待中アカウント
   *  (一般メンバー固定)。既にアドレス / アカウントがあれば何も作らず 409。 */
  function onboard(localPart: string, displayName: string): { user: DemoRosterUser; address: string } | Response {
    const address = `${localPart}@${EMAIL_DOMAIN}`;
    if (users.some((u) => u.email === address)) return problem("GATEWAY_ONBOARD_EMAIL_EXISTS", `${address} のアカウントは既にあります`, 409);
    if (emails.some((a) => a.localPart === localPart) || teamLists.some((l) => l.localPart === localPart)) {
      return problem("MAIL_EMAIL_ROUTING_CONFLICT", "このアドレスは既に使われています", 409);
    }
    const memberRole = roles.find((r) => r.isSystem && r.name === "member");
    emails.push({ id: rid("eml"), localPart, address, destination: MAIL_WORKER_DESTINATION, enabled: true, createdAt: isoNow() });
    const user: DemoRosterUser = { id: rid("usr"), orgId: ORG, displayName, email: address, githubLogin: null, avatarUrl: null, status: "active", source: "manual", roleIds: memberRole ? [memberRole.id] : [], createdAt: isoNow(), updatedAt: isoNow() };
    users.push(user);
    audit("identity.user.invited", "user", user.id, { email: address, via: "participation-onboard" });
    return { user, address };
  }

  /** Active, real members (times channels #850; Slack-import placeholders excluded). */
  const activeMembers = (): { id: string; displayName: string; email: string }[] =>
    users.filter((u) => u.status === "active" && !u.email.endsWith("@slack-import.invalid")).map((u) => ({ id: u.id, displayName: u.displayName, email: u.email }));

  return { handle, addUsers, findUser, onboard, activeMembers };
}

// ── transport helpers ─────────────────────────────────────────────────────────
// ── chat (FE6) ────────────────────────────────────────────────────────────────
// Read-mostly chat seed for the demo transport: a full Slack-style channel set so
// the sidebar renders 全体 / チーム別 / 役割別 channels out of the box. Channel names
// stay romaji for consistency (#7); Japanese topics describe each one. Team channels
// mirror member-service's real 運営チーム (統括/開発/当日進行/スポンサー/会場/集客広報)
// — no invented teams. Messages/WS are not seeded (no WS in demo): channels open to a
// clean empty timeline; the sidebar list is the enriched surface.
interface DemoChatChannel {
  id: string;
  type: "topic" | "event" | "dm";
  name: string;
  topic: string | null;
  eventId: string | null;
  memberCount: number;
  memberIds?: string[]; // dm only: participants (the FE labels a DM by the other side)
  // Mutable via the channel details modal (PATCH / members) for the session.
  archived?: boolean;
  version?: number;
  roster?: { userId: string; role: "admin" | "member"; joinedAt: string }[];
  visibility?: "public" | "private"; // default: dm -> private, else public
}

type DemoMessage = Record<string, unknown> & { id: string; channelId: string; threadRootId: string | null };

function createChatStore({
  addUsers,
  activeMembers,
}: {
  addUsers: (list: { id: string; displayName: string }[]) => void;
  activeMembers: () => { id: string; displayName: string; email: string }[];
}) {
  const CH_TS = "2026-08-01T00:00:00.000Z";
  // 全体: everyone. announcements is the read-mostly 全体周知 channel.
  const overall: DemoChatChannel[] = [
    { id: "chn_general", type: "topic", name: "general", topic: "全体連絡・雑多な共有 📣", eventId: null, memberCount: 24 },
    { id: "chn_announcements", type: "topic", name: "announcements", topic: "運営からのお知らせ・全体周知（重要連絡）", eventId: null, memberCount: 24 },
    { id: "chn_random", type: "topic", name: "random", topic: "雑談なんでも ☕", eventId: null, memberCount: 21 },
  ];
  // チーム別: one per real member-service 運営チーム (key / 表示名 / 説明はロスター準拠).
  const teamChannels: DemoChatChannel[] = [
    { id: "chn_team_soukatsu", type: "topic", name: "team-soukatsu", topic: "統括チーム — 全体意思決定・進行統制・チーム間調整", eventId: null, memberCount: 3 },
    { id: "chn_team_dev", type: "topic", name: "team-dev", topic: "開発チーム — 運営ツール内製・名簿・当日連絡基盤", eventId: null, memberCount: 3 },
    { id: "chn_team_ops", type: "topic", name: "team-ops", topic: "当日進行チーム — 進行管理・タイムテーブル・人員配置", eventId: null, memberCount: 2 },
    { id: "chn_team_sponsor", type: "topic", name: "team-sponsor", topic: "スポンサーチーム — 協賛打診・メニュー設計・契約", eventId: null, memberCount: 2 },
    { id: "chn_team_venue", type: "topic", name: "team-venue", topic: "会場チーム — 会場・設営・ネットワーク／配信", eventId: null, memberCount: 2 },
    { id: "chn_team_pr", type: "topic", name: "team-pr", topic: "集客広報チーム — LP・SNS・デザイン・広報／集客", eventId: null, memberCount: 3 },
  ];
  // 役割/目的別: cross-cutting roles & workstreams that span teams.
  const roleChannels: DemoChatChannel[] = [
    { id: "chn_admin", type: "topic", name: "admin", topic: "管理者運用・権限管理・全体統制（admin 向け）", eventId: null, memberCount: 4 },
    { id: "chn_maintainers", type: "topic", name: "maintainers", topic: "メンテナ調整・リリース判断・レビュー割当", eventId: null, memberCount: 5 },
    { id: "chn_dev", type: "topic", name: "dev", topic: "開発・デプロイ・コードレビュー", eventId: null, memberCount: 8 },
    { id: "chn_design", type: "topic", name: "design", topic: "UI/UX・デザインレビュー", eventId: null, memberCount: 6 },
    { id: "chn_pr", type: "topic", name: "pr-koho", topic: "広報・集客・SNS 運用（目的別）", eventId: null, memberCount: 6 },
    { id: "chn_help", type: "topic", name: "help", topic: "質問・困りごと・サポート", eventId: null, memberCount: 24 },
  ];
  // イベント: the conference operations channel (grouped under イベント in the sidebar).
  const eventChannels: DemoChatChannel[] = [
    { id: "chn_evt_conf", type: "event", name: "北陸itカンファレンス", topic: "北陸ITカンファレンス2026 運営チャネル", eventId: "evt_1", memberCount: 18 },
  ];
  // ダイレクト: one seeded 1:1 DM so the section and a DM timeline are visible at once.
  const dmChannels: DemoChatChannel[] = [
    { id: "chn_dm_bob", type: "dm", name: "DM", topic: null, eventId: null, memberCount: 2, memberIds: [ME_ID, "usr_bob"] },
  ];
  const all = [...overall, ...teamChannels, ...roleChannels, ...eventChannels, ...dmChannels];

  const toWire = (c: DemoChatChannel) => ({
    id: c.id,
    orgId: ORG,
    type: c.type,
    name: c.name,
    topic: c.topic,
    eventId: c.eventId,
    visibility: c.visibility ?? (c.type === "dm" ? "private" : "public"),
    archived: c.archived ?? false,
    memberCount: c.roster?.length ?? c.memberCount,
    ...(c.memberIds ? { memberIds: c.memberIds } : {}),
    version: c.version ?? 1,
    createdAt: CH_TS,
    updatedAt: CH_TS,
  });
  const byId = new Map(all.map((c) => [c.id, c]));
  // Channel roster, materialized on first use: the demo admin (channel admin) plus seed
  // users up to the channel's size, so the details modal's メンバー tab has real names.
  const rosterOf = (c: DemoChatChannel) => {
    if (!c.roster) {
      const others = SEED_USERS.filter((u) => u.id !== ME_ID).slice(0, Math.max(0, c.memberCount - 1));
      c.roster = [
        { userId: ME_ID, role: "admin", joinedAt: CH_TS },
        ...others.map((u) => ({ userId: u.id, role: "member" as const, joinedAt: CH_TS })),
      ];
    }
    return c.roster;
  };

  // Org-wide sidebar sections: ONE shared set every account sees (chat/0007). Writes need
  // 編集 + chat:manage_sections like chat-service's POLICY_TABLE (403 otherwise). The demo
  // admin starts with one 「運営」 section holding #admin so the feature shows at once.
  interface DemoSection { id: string; name: string; position: number; createdAt: string }
  const shared: { items: DemoSection[]; assignments: Record<string, string> } = {
    items: [{ id: "sec_demo_ops", name: "運営", position: 0, createdAt: CH_TS }],
    assignments: { chn_admin: "sec_demo_ops" },
  };
  let sectionSeq = 0;
  const canManageSections = () => {
    const perms = currentAccount().permissions;
    return perms.includes("app:chat:edit") && perms.includes("chat:manage_sections");
  };
  const sectionsForbidden = (): Response =>
    json({ error: { code: "FORBIDDEN", message: "chat:manage_sections required", retryable: false } } satisfies ErrorResponse, 403);
  const sectionName = (raw: unknown): string | null => {
    const name = typeof raw === "string" ? raw.trim() : "";
    return name.length >= 1 && name.length <= 40 ? name : null;
  };

  // Seeded timeline for #general — includes a SYSTEM post (authorId: null, chat-service
  // `kind: "system"`). System posts have no author; the client must render them as
  // "システム" and never feed null into the Avatar (initials(null).trim() would crash
  // the whole chat screen). This seed is the demo regression guard for that fix.
  const msg = (over: Partial<Record<string, unknown>> & { id: string; authorId: string | null; body: string; createdAt: string }) => ({
    channelId: "chn_general",
    threadRootId: null,
    replyCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    version: 1,
    ...over,
  });
  // Seed a couple of URL-bearing posts so the autolink + OGP preview card (mock
  // unfurl for known hosts; none for unknown) is visible without typing anything.
  const generalMessages = [
    msg({ id: "msg_01SEEDGEN0000000000000SYS", authorId: null, body: "Channel #general created.", createdAt: "2026-08-01T00:00:00.000Z" }),
    // Custom emoji reactions: :kit-dev: is registered from the start (image), :partyparrot:
    // only after an admin runs 「Slack の絵文字を取り込む」 (text until then — the before/after).
    msg({
      id: "msg_01SEEDGEN0000000000000WEL",
      authorId: ME_ID,
      body: "北陸ITカンファレンス運営チャンネルへようこそ 🎉",
      createdAt: "2026-08-01T00:05:00.000Z",
      reactions: [
        { emoji: "🎉", userIds: ["usr_bob", "usr_emi"] },
        { emoji: ":kit-dev:", userIds: ["usr_bob", ME_ID] },
        { emoji: ":partyparrot:", userIds: ["usr_emi"] },
      ],
    }),
    msg({
      id: "msg_01SEEDGEN0000000000000URL",
      authorId: "usr_bob",
      body: "LP の最新版はこちらです https://developershub.jp/conf/2026 実装は https://github.com/KIT-DevelopersHub/dub-ecosystem にあります。",
      createdAt: "2026-08-01T00:10:00.000Z",
    }),
    msg({
      id: "msg_01SEEDGEN0000000000000UR2",
      authorId: ME_ID,
      body: "こっちは画像なしのサイトです https://example.com/ このページは OGP ないみたいですね https://no-ogp.invalid/page",
      createdAt: "2026-08-01T00:12:00.000Z",
    }),
    // チーム単位メンション: 個人を1人ずつ書かずチーム全員へ。team_hq は ME の所属なので
    // 行が「自分宛」ハイライトになる (team_corp は所属していない別チーム)。
    msg({
      id: "msg_01SEEDGEN0000000000000ZTM",
      authorId: "usr_bob",
      body: "<!team:team_hq> 明日の定例は 10:00 開始に変更します。<!team:team_corp> 契約書のレビューもお願いします 🙏",
      createdAt: "2026-08-01T00:14:00.000Z",
    }),
    // メッセージリンクの展開 (Slack unfurl): 同じチャンネル / DM / 読めないメッセージへのリンク。
    msg({
      id: "msg_01SEEDGEN0000000000000ZUL",
      authorId: "usr_emi",
      body: `LP の場所はこのメッセージにまとまっています ${demoMessageLink("chn_general", "msg_01SEEDGEN0000000000000URL")}`,
      createdAt: "2026-08-01T00:16:00.000Z",
    }),
    msg({
      id: "msg_01SEEDGEN0000000000000ZUM",
      authorId: ME_ID,
      body: `DM で相談された件です ${demoMessageLink("chn_dm_bob", "msg_01SEEDDMB0000000000000001")} 削除されたメッセージへのリンクはこう見えます ${demoMessageLink("chn_general", "msg_01SEEDGEN000000000000GONE")}`,
      createdAt: "2026-08-01T00:18:00.000Z",
    }),
    // 転送 (Slack の「メッセージを転送する」): 引用カードで表示される。
    msg({
      id: "msg_01SEEDGEN0000000000000ZVF",
      authorId: "usr_bob",
      body: buildForwardBody({
        comment: "定例の変更、全体にも共有しておきます",
        text: "明日の定例は 10:00 開始に変更します。",
        authorName: "佐藤 太郎",
        sourceChannelName: "#team-soukatsu",
      }),
      createdAt: "2026-08-01T00:20:00.000Z",
    }),
  ];
  // 「後で」: the demo admin starts with saved items, reminders and one 完了 (this device only).
  seedLaterDemoPrefs(ME_ID, {
    saved: [
      { messageId: "msg_01SEEDGEN0000000000000URL", channelId: "chn_general", authorId: "usr_bob", excerpt: "LP の最新版はこちらです https://developershub.jp/conf/2026" },
      { messageId: "msg_01SEEDDMB0000000000000001", channelId: "chn_dm_bob", authorId: "usr_bob", excerpt: "LP の文言、確認してもらえますか？急ぎではないです 🙏" },
    ],
    reminders: [
      { messageId: "msg_01SEEDGEN0000000000000ZTM", channelId: "chn_general", authorId: "usr_bob", excerpt: "@統括チーム 明日の定例は 10:00 開始に変更します。", inMinutes: 180 },
      { messageId: "msg_01SEEDGEN0000000000000UR2", channelId: "chn_general", authorId: ME_ID, excerpt: "こっちは画像なしのサイトです https://example.com/", inMinutes: 60 * 24 * 3 },
    ],
    completed: [{ messageId: "msg_01SEEDGEN0000000000000WEL", channelId: "chn_general", authorId: ME_ID, excerpt: "北陸ITカンファレンス運営チャンネルへようこそ 🎉" }],
  });
  // Posted messages persist for the session (per channel) so a sent URL renders
  // its card in place; ids are minted ascending so they sort after the seed.
  const posted = new Map<string, ReturnType<typeof msg>[]>();
  let postSeq = 0;
  const dmMessages = [
    msg({ id: "msg_01SEEDDMB0000000000000001", channelId: "chn_dm_bob", authorId: "usr_bob", body: "LP の文言、確認してもらえますか？急ぎではないです 🙏", createdAt: "2026-08-01T01:00:00.000Z" }),
    msg({ id: "msg_01SEEDDMB0000000000000002", channelId: "chn_dm_bob", authorId: ME_ID, body: "了解です、今日中に見ます！", createdAt: "2026-08-01T01:03:00.000Z" }),
  ];
  // チャンネル取り込み (Slack): the shared fe6 simulator drives the jobs; a finished job
  // materializes its Dub channel (thread, reactions, placeholder authors, pins, files).
  const imported = new Map<string, { messages: DemoMessage[]; pinnedIds: string[] }>();
  const materializeImport = (c: ImportedChannel) => {
    const existing = byId.get(c.id);
    if (existing) {
      existing.archived = c.archived;
    } else {
      const created: DemoChatChannel = { id: c.id, type: "topic", name: c.name, topic: c.topic, eventId: null, memberCount: c.memberCount, visibility: c.visibility, archived: c.archived };
      all.push(created);
      byId.set(created.id, created);
    }
    imported.set(c.id, { messages: c.messages as unknown as DemoMessage[], pinnedIds: [...c.pinnedIds] });
    addUsers(c.placeholderUsers);
  };
  const slackImport = createSlackImportSim({
    // usr_ken is a disabled (退会済み) roster account — still matched by email.
    authors: { me: ME_ID, a: "usr_bob", b: "usr_emi", disabled: "usr_ken" },
    onDone: materializeImport,
  });
  // カスタム絵文字 (Slack): the shared fe6 simulator (two pre-imported, the rest on import).
  const customEmoji = createCustomEmojiSim();
  // times チャンネル (#850): one Dub chat channel per active member, owned by them.
  const timesSim = createTimesSim({
    members: activeMembers,
    channels: () => all.filter((c) => c.type !== "dm").map((c) => ({ id: c.id, name: c.name, createdBy: null, archived: c.archived === true })),
    createChannel: ({ ownerId, name, visibility, topic }) => {
      const created: DemoChatChannel = {
        id: `chn_times_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        type: "topic",
        name,
        topic,
        eventId: null,
        memberCount: 1,
        roster: [{ userId: ownerId, role: "admin", joinedAt: new Date().toISOString() }],
        visibility,
      };
      all.push(created);
      byId.set(created.id, created);
      return created.id;
    },
  });
  const simResponse = (r: ReturnType<typeof slackImport.step>): Response =>
    r.ok ? json(r.value, r.status) : json({ error: { code: r.code, message: r.message, retryable: false } } satisfies ErrorResponse, r.status);

  const messagesOf = (channelId: string | null): DemoMessage[] => [
    ...(channelId === "chn_general" ? generalMessages : []),
    ...(channelId === "chn_dm_bob" ? dmMessages : []),
    ...(channelId ? (imported.get(channelId)?.messages ?? []) : []),
    ...(channelId ? (posted.get(channelId) ?? []) : []),
  ];

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    if (pathname.startsWith("/api/v1/chat/custom-emojis")) {
      if (method === "GET" && pathname === "/api/v1/chat/custom-emojis") return json({ items: customEmoji.list() });
      if (method === "POST" && pathname === "/api/v1/chat/custom-emojis/slack-import") {
        const after = (body as { after?: unknown } | null)?.after;
        return json(customEmoji.importStep(typeof after === "string" ? after : null));
      }
      const img = /^\/api\/v1\/chat\/custom-emojis\/([^/]+)\/image$/.exec(pathname);
      if (img && method === "GET") {
        const found = customEmoji.image(decodeURIComponent(img[1]!));
        if (!found) return notFound(`GET ${pathname}`);
        return new Response(found.body, { status: 200, headers: { "content-type": found.contentType, "cache-control": "private, max-age=86400" } });
      }
      return null;
    }
    {
      // Reaction toggle (Slack-parity, incl. custom ":name:") on any demo message — mutated in
      // place so the reaction survives a timeline refetch for the session.
      const m = /^\/api\/v1\/chat\/messages\/([^/]+)\/reactions$/.exec(pathname);
      if (m && method === "POST") {
        const id = decodeURIComponent(m[1]!);
        const emoji = (body as { emoji?: unknown } | null)?.emoji;
        if (typeof emoji !== "string" || !emoji) return validationFailed("emoji is required");
        const all = [...generalMessages, ...dmMessages, ...[...imported.values()].flatMap((x) => x.messages), ...[...posted.values()].flat()] as DemoMessage[];
        const target = all.find((x) => x.id === id);
        if (!target) return notFound(`POST ${pathname}`);
        const me = currentAccount().id;
        const reactions = ((target.reactions as { emoji: string; userIds: string[] }[] | undefined) ?? []).map((r) => ({ ...r, userIds: [...r.userIds] }));
        const r = reactions.find((x) => x.emoji === emoji);
        if (!r) reactions.push({ emoji, userIds: [me] });
        else r.userIds = r.userIds.includes(me) ? r.userIds.filter((u) => u !== me) : [...r.userIds, me];
        target.reactions = reactions.filter((x) => x.userIds.length > 0);
        return json({ messageId: id, reactions: target.reactions });
      }
    }
    if (pathname.startsWith("/api/v1/chat/times/")) {
      // Same gate as chat-service: 編集 + chat:times.
      const perms = currentAccount().permissions;
      if (!perms.includes("app:chat:edit") || !perms.includes("chat:times")) {
        return json({ error: { code: "FORBIDDEN", message: "chat:times required", retryable: false } } satisfies ErrorResponse, 403);
      }
      if (method === "GET" && pathname === "/api/v1/chat/times/preview") return json(timesSim.preview());
      if (method === "POST" && pathname === "/api/v1/chat/times/bulk") {
        const ids = (body as { userIds?: unknown } | null)?.userIds;
        return json(timesSim.bulk(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : undefined));
      }
      return null;
    }
    if (pathname.startsWith("/api/v1/chat/slack-import/")) {
      if (method === "GET" && pathname === "/api/v1/chat/slack-import/channels") return json({ items: slackImport.listChannels() });
      if (method === "GET" && pathname === "/api/v1/chat/slack-import/jobs") {
        return json({ items: slackImport.listJobs(Number(url.searchParams.get("limit") ?? 20) || 20) });
      }
      if (method === "POST" && pathname === "/api/v1/chat/slack-import/jobs") {
        return simResponse(slackImport.createJob((body as { channel?: unknown } | null)?.channel));
      }
      const step = /^\/api\/v1\/chat\/slack-import\/jobs\/([^/]+)\/step$/.exec(pathname);
      if (step && method === "POST") return simResponse(slackImport.step(decodeURIComponent(step[1]!)));
      const one = /^\/api\/v1\/chat\/slack-import\/jobs\/([^/]+)$/.exec(pathname);
      if (one && method === "GET") return simResponse(slackImport.getJob(decodeURIComponent(one[1]!)));
      return null;
    }
    if (method === "POST" && pathname === "/api/v1/chat/messages") {
      const req = (body ?? {}) as { channelId?: string; body?: string; threadRootId?: string | null };
      if (!req.channelId || typeof req.body !== "string") return notFound(`POST ${pathname}`);
      const created = msg({
        id: `msg_01ZDEMO${String(++postSeq).padStart(4, "0")}${Date.now().toString(36).toUpperCase()}`,
        channelId: req.channelId,
        authorId: currentAccount().id, // /me is account-scoped (account switcher)
        body: req.body,
        threadRootId: req.threadRootId ?? null,
        createdAt: new Date().toISOString(),
      });
      posted.set(req.channelId, [...(posted.get(req.channelId) ?? []), created]);
      return json(created, 201);
    }
    if (method === "GET" && pathname === "/api/v1/chat/unfurl") {
      // Backend-free: fixed OGP for well-known hosts, null (= no card) otherwise.
      const target = url.searchParams.get("url") ?? "";
      return json({ url: target, preview: mockUnfurl(target) });
    }
    if (method === "POST" && pathname === "/api/v1/chat/channels") {
      // Same gates as chat-service: 編集 + chat:create, plus chat:create_private for a private
      // channel. Same participant set -> the existing DM (dm_key dedup).
      const req = (body ?? {}) as { type?: string; name?: string; topic?: string; visibility?: "public" | "private"; memberIds?: string[] };
      const perms = currentAccount().permissions;
      const missing = !perms.includes("app:chat:edit")
        ? "app:chat:edit"
        : !perms.includes("chat:create")
          ? "chat:create"
          : req.type !== "dm" && req.visibility === "private" && !perms.includes("chat:create_private")
            ? "chat:create_private"
            : null;
      if (missing) {
        return json({ error: { code: "FORBIDDEN", message: `${missing} required`, retryable: false } } satisfies ErrorResponse, 403);
      }
      if (req.type === "topic") {
        const created: DemoChatChannel = {
          id: `chn_topic_${Date.now().toString(36)}`,
          type: "topic",
          name: req.name || "channel",
          topic: req.topic ?? null,
          eventId: null,
          memberCount: 1,
          roster: [{ userId: currentAccount().id, role: "admin", joinedAt: CH_TS }],
          visibility: req.visibility === "private" ? "private" : "public",
        };
        all.push(created);
        byId.set(created.id, created);
        return json(toWire(created), 201);
      }
      if (req.type !== "dm") return notFound(`POST ${pathname} (type=${String(req.type)})`);
      const memberIds = [...new Set([currentAccount().id, ...(req.memberIds ?? [])])];
      const key = [...memberIds].sort().join(",");
      const existing = all.find((c) => c.type === "dm" && [...(c.memberIds ?? [])].sort().join(",") === key);
      if (existing) return json(toWire(existing));
      const created: DemoChatChannel = {
        id: `chn_dm_${Date.now().toString(36)}`,
        type: "dm",
        name: req.name || "DM",
        topic: null,
        eventId: null,
        memberCount: memberIds.length,
        memberIds,
      };
      all.push(created);
      byId.set(created.id, created);
      return json(toWire(created), 201);
    }
    if (method === "GET" && pathname === "/api/v1/chat/channels") {
      // Optional ?eventId= filter (contract): event channels for that event only.
      const eventId = url.searchParams.get("eventId");
      const me = currentAccount().id;
      const visible = all.filter((c) => c.type !== "dm" || (c.memberIds ?? []).includes(me)); // DMs: participants only
      const list = eventId ? visible.filter((c) => c.eventId === eventId) : visible;
      return json(list.map(toWire)); // raw array (not Paginated) per fe6 contract
    }
    if (method === "GET" && pathname === "/api/v1/chat/unread") {
      return json([]); // no unread badges in demo
    }
    if (pathname === "/api/v1/chat/sections") {
      const mine = shared;
      if (method === "GET") {
        return json({ items: [...mine.items].sort((a, b) => a.position - b.position), assignments: { ...mine.assignments } });
      }
      if (method === "POST") {
        if (!canManageSections()) return sectionsForbidden();
        const name = sectionName((body as { name?: unknown } | null)?.name);
        if (!name) return validationFailed("section name must be 1..40 chars");
        const position = mine.items.reduce((max, x) => Math.max(max, x.position + 1), 0);
        const created: DemoSection = { id: `sec_demo_${++sectionSeq}`, name, position, createdAt: new Date().toISOString() };
        mine.items.push(created);
        return json(created, 201);
      }
    }
    {
      const m = /^\/api\/v1\/chat\/sections\/([^/]+)$/.exec(pathname);
      if (m && (method === "PATCH" || method === "DELETE")) {
        if (!canManageSections()) return sectionsForbidden();
        const mine = shared;
        const id = decodeURIComponent(m[1]!);
        const idx = mine.items.findIndex((x) => x.id === id);
        if (idx < 0) return notFound(`${method} ${pathname}`);
        if (method === "DELETE") {
          mine.items.splice(idx, 1);
          for (const [c, sec] of Object.entries(mine.assignments)) if (sec === id) delete mine.assignments[c];
          return json(null, 204);
        }
        const req = (body ?? {}) as { name?: unknown; position?: unknown };
        const next = { ...mine.items[idx]! };
        if (req.name !== undefined) {
          const name = sectionName(req.name);
          if (!name) return validationFailed("section name must be 1..40 chars");
          next.name = name;
        }
        if (typeof req.position === "number") next.position = req.position;
        mine.items[idx] = next;
        return json(next);
      }
    }
    {
      const m = /^\/api\/v1\/chat\/channels\/([^/]+)\/section$/.exec(pathname);
      if (m && method === "PUT") {
        const channelId = decodeURIComponent(m[1]!);
        if (!canManageSections()) return sectionsForbidden();
        const sectionId = (body as { sectionId?: string | null } | null)?.sectionId ?? null;
        const mine = shared;
        if (!byId.has(channelId)) return notFound(`PUT ${pathname}`);
        if (sectionId !== null && !mine.items.some((x) => x.id === sectionId)) return notFound(`PUT ${pathname} (section)`);
        if (sectionId === null) delete mine.assignments[channelId];
        else mine.assignments[channelId] = sectionId;
        return json(null, 204);
      }
    }
    {
      // Public <-> private, like chat-service: 編集 + chat:change_visibility (403 otherwise),
      // DM 400, stale version 409, same value = unchanged. Existing members stay.
      const m = /^\/api\/v1\/chat\/channels\/([^/]+)\/visibility$/.exec(pathname);
      if (m && method === "PUT") {
        const perms = currentAccount().permissions;
        if (!perms.includes("app:chat:edit") || !perms.includes("chat:change_visibility")) {
          return json({ error: { code: "FORBIDDEN", message: "chat:change_visibility required", retryable: false } } satisfies ErrorResponse, 403);
        }
        const c = byId.get(decodeURIComponent(m[1]!));
        if (!c) return notFound(`PUT ${pathname}`);
        if (c.type === "dm") return validationFailed("dm_visibility_fixed");
        const req = (body ?? {}) as { visibility?: unknown; version?: unknown };
        if (req.visibility !== "public" && req.visibility !== "private") return validationFailed("visibility must be public|private");
        if (req.version !== (c.version ?? 1)) {
          return json({ error: { code: "CHAT_VERSION_CONFLICT", message: "version conflict", retryable: false } } satisfies ErrorResponse, 409);
        }
        if ((c.visibility ?? "public") !== req.visibility) {
          c.visibility = req.visibility;
          c.version = (c.version ?? 1) + 1;
        }
        return json(toWire(c));
      }
    }
    {
      const m = /^\/api\/v1\/chat\/channels\/([^/]+)$/.exec(pathname);
      if (m && method === "GET") {
        const c = byId.get(decodeURIComponent(m[1]!));
        if (!c) return notFound(`GET ${pathname}`);
        if (c.type === "dm") return json({ channel: toWire(c), membership: { channelId: c.id, userId: ME_ID, role: "member", joinedAt: CH_TS } });
        const mine = rosterOf(c).find((r) => r.userId === currentAccount().id);
        return json({ channel: toWire(c), membership: mine ? { channelId: c.id, ...mine } : null });
      }
      if (m && method === "PATCH") {
        // Rename / topic / archive with the optimistic-lock version, like chat-service.
        const c = byId.get(decodeURIComponent(m[1]!));
        if (!c) return notFound(`PATCH ${pathname}`);
        const req = (body ?? {}) as { name?: unknown; topic?: unknown; archived?: unknown; version?: unknown };
        if (req.version !== (c.version ?? 1)) {
          const err: ErrorResponse = { error: { code: "CHAT_VERSION_CONFLICT", message: "version conflict", retryable: false } };
          return json(err, 409);
        }
        if (req.name !== undefined) {
          const name = typeof req.name === "string" ? req.name.trim() : "";
          if (!name) return validationFailed("name is required");
          c.name = name;
        }
        if (req.topic !== undefined) c.topic = typeof req.topic === "string" && req.topic.trim() ? req.topic : null;
        if (typeof req.archived === "boolean") c.archived = req.archived;
        c.version = (c.version ?? 1) + 1;
        return json(toWire(c));
      }
      if (m && method === "DELETE") {
        // Hard delete: the channel, its posts and its (shared) section assignment go.
        const id = decodeURIComponent(m[1]!);
        const c = byId.get(id);
        if (!c) return notFound(`DELETE ${pathname}`);
        if (c.type === "dm") return validationFailed("direct messages cannot be deleted");
        all.splice(all.indexOf(c), 1);
        byId.delete(id);
        posted.delete(id);
        delete shared.assignments[id];
        return json(null, 204);
      }
    }
    {
      const m = /^\/api\/v1\/chat\/channels\/([^/]+)\/read$/.exec(pathname);
      if (m && method === "POST") return json(null, 204);
    }
    if (method === "GET" && pathname === "/api/v1/chat/messages") {
      const channelId = url.searchParams.get("channelId");
      // #general opens to a seeded timeline (incl. a system post); others start empty
      // and grow with posts made during the session. Like chat-service: the channel
      // timeline holds top-level posts only; ?threadRootId= returns that thread's replies.
      const threadRootId = url.searchParams.get("threadRootId");
      return json(page(messagesOf(channelId).filter((m) => (m.threadRootId ?? null) === (threadRootId || null))));
    }
    {
      // Members / pins: demo returns a small roster and no pins (bare arrays per the
      // fe6 contract) so opening a channel does not 404 those companion fetches.
      const mem = /^\/api\/v1\/chat\/channels\/([^/]+)\/members$/.exec(pathname);
      if (mem && method === "GET") {
        const channelId = decodeURIComponent(mem[1]!);
        const dmMembers = byId.get(channelId)?.memberIds;
        if (dmMembers) return json(dmMembers.map((userId) => ({ channelId, userId, role: "member", joinedAt: CH_TS })));
        const c = byId.get(channelId);
        if (!c) return notFound(`GET ${pathname}`);
        return json(rosterOf(c).map((r) => ({ channelId, ...r })));
      }
      if (mem && method === "POST") {
        const channelId = decodeURIComponent(mem[1]!);
        const c = byId.get(channelId);
        const userId = (body as { userId?: unknown } | null)?.userId;
        if (!c || typeof userId !== "string") return notFound(`POST ${pathname}`);
        const roster = rosterOf(c);
        let row = roster.find((r) => r.userId === userId);
        if (!row) {
          row = { userId, role: "member", joinedAt: new Date().toISOString() };
          roster.push(row);
        }
        return json({ channelId, ...row }, 201);
      }
      const memDel = /^\/api\/v1\/chat\/channels\/([^/]+)\/members\/([^/]+)$/.exec(pathname);
      if (memDel && method === "DELETE") {
        const c = byId.get(decodeURIComponent(memDel[1]!));
        if (!c) return notFound(`DELETE ${pathname}`);
        const userId = decodeURIComponent(memDel[2]!);
        c.roster = rosterOf(c).filter((r) => r.userId !== userId);
        return json(null, 204);
      }
      const pin = /^\/api\/v1\/chat\/channels\/([^/]+)\/pins$/.exec(pathname);
      if (pin && method === "GET") {
        const channelId = decodeURIComponent(pin[1]!);
        const imp = imported.get(channelId);
        return json(imp ? imp.messages.filter((m) => imp.pinnedIds.includes(m.id)) : []);
      }
    }
    return null;
  }

  return { handle };
}

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function validationFailed(message: string): Response {
  const body: ErrorResponse = { error: { code: "VALIDATION_FAILED", message, retryable: false } };
  return json(body, 400);
}
/** 担当は必須 — mirrors task-service's 400 `{ field: "assigneeId", reason: "required" }`. */
function assigneeRequired(): Response {
  const body: ErrorResponse = {
    error: {
      code: "VALIDATION_FAILED",
      message: "assigneeId or assigneeTeamId is required",
      retryable: false,
      details: [{ field: "assigneeId", reason: "required" }],
    },
  };
  return json(body, 400);
}
function notFound(route: string): Response {
  const body: ErrorResponse = { error: { code: "NOT_FOUND", message: `demo: no handler for ${route}`, retryable: false } };
  return json(body, 404);
}
function page<T>(items: T[]): { items: T[]; nextCursor: string | null } {
  return { items, nextCursor: null };
}

/** Match a demo feature route; return a Response or null to fall through to boot. */
function matchDemoRoute(method: string, pathname: string, url: URL, body?: unknown): Response | null {
  const seg = (re: RegExp): string | null => {
    const m = re.exec(pathname);
    return m ? decodeURIComponent(m[1]!) : null;
  };

  // Persist the per-user gantt view state (manual drag order) so a reorder sticks
  // across the round-trip (LWW, no version — a personal setting). Without this the
  // demo would snap the order back after the optimistic override releases.
  if (method === "PUT" && pathname === "/api/v1/gantt/views") {
    const ev = url.searchParams.get("eventId") ?? url.searchParams.get("event") ?? "evt_1";
    const b = (body ?? {}) as Partial<gantt.PutGanttViewRequest>;
    const cur = ganttViewFor(ev);
    const next: gantt.GanttViewState = {
      eventId: cur.eventId,
      zoom: b.zoom ?? cur.zoom,
      collapsedTaskIds: b.collapsedTaskIds ?? cur.collapsedTaskIds,
      orderedTaskIds: b.orderedTaskIds ?? cur.orderedTaskIds ?? [],
    };
    GANTT_VIEWS[ev] = next;
    return json(next);
  }

  // AI のまとめ (#879) — flag OFF like production: GET = preview, run = 409, ask = disabled.
  {
    const id = seg(/^\/api\/v1\/events\/([^/]+)\/digest$/);
    if (id && method === "GET") return json(demoDigestState(id));
    const runId = seg(/^\/api\/v1\/events\/([^/]+)\/digest\/run$/);
    if (runId && method === "POST") return json({ error: { code: "EVENT_AI_DIGEST_DISABLED", message: "AI digest is disabled" } }, 409);
    const askId = seg(/^\/api\/v1\/events\/([^/]+)\/ask$/);
    if (askId && method === "POST") return json({ status: "disabled", answer: null, sources: [] } satisfies event.AskEventResponse);
    // Header AI panel (T-1020): the demo has no Mac mini → 「AI機能は使えません」.
    if (pathname === "/api/v1/ai/ask" && method === "POST") return json({ status: "disabled", answer: null, sources: [] } satisfies event.AskAssistantResponse);
  }

  // 使うアプリ save — full replace, unknown ids rejected like event-service.
  {
    const id = seg(/^\/api\/v1\/events\/([^/]+)\/apps$/);
    if (id && method === "PUT") {
      const apps = (body as { enabledApps?: unknown } | undefined)?.enabledApps;
      if (!eventValues.isEnabledAppList(apps)) {
        const err: ErrorResponse = { error: { code: "VALIDATION_FAILED", message: "unknown app id", retryable: false } };
        return json(err, 400);
      }
      DEMO_EVENT_APPS[id] = { apps: eventValues.resolveEnabledApps(apps), updatedAt: isoNow() };
      return json(demoEventApps(id));
    }
  }

  // Shared section layout save — version-locked (see DemoSectionLayout above).
  {
    const id = seg(/^\/api\/v1\/events\/([^/]+)\/section-layout$/);
    if (id && method === "PUT") {
      const b = (body ?? {}) as { data?: Partial<DemoSectionLayoutData>; version?: number };
      const current = loadDemoSectionLayout(id);
      if (typeof b.version !== "number" || b.version !== current.version) {
        const err: ErrorResponse = { error: { code: "EVENT_VERSION_CONFLICT", message: "version conflict", retryable: false } };
        return json(err, 409);
      }
      const order = Array.isArray(b.data?.order) ? b.data!.order.filter((x): x is string => typeof x === "string") : [];
      const hidden = Array.isArray(b.data?.hidden) ? b.data!.hidden.filter((x): x is string => typeof x === "string") : [];
      const next: DemoSectionLayout = { eventId: id, data: { order, hidden }, version: current.version + 1, updatedAt: isoNow() };
      saveDemoSectionLayout(next);
      return json(next);
    }
  }

  // events — edit (PATCH) + archive (DELETE). Mutates the in-memory seed so the demo
  // shows optimistic save → persisted reflection for name / schedule / description.
  {
    const id = seg(/^\/api\/v1\/events\/([^/]+)$/);
    if (id && (method === "PATCH" || method === "DELETE")) {
      const cur = EVENT_DETAIL[id];
      if (!cur) return notFound(`${method} ${pathname}`);
      if (method === "DELETE") {
        EVENT_DETAIL[id] = { ...cur, archivedAt: isoNow(), version: cur.version + 1, updatedAt: isoNow() };
        const li = EVENTS.findIndex((e) => e.id === id);
        if (li >= 0) EVENTS.splice(li, 1); // drop from the list summary
        return new Response(null, { status: 204 });
      }
      const b = (body ?? {}) as Partial<event.UpdateEventRequest>;
      const next: event.EventDetail = {
        ...cur,
        title: b.title ?? cur.title,
        description: b.description !== undefined ? b.description : cur.description,
        phase: b.phase ?? cur.phase,
        startsAt: b.startsAt !== undefined ? b.startsAt : cur.startsAt,
        endsAt: b.endsAt !== undefined ? b.endsAt : cur.endsAt,
        venue: b.venue !== undefined ? b.venue : (cur.venue ?? null),
        capacity: b.capacity !== undefined ? b.capacity : (cur.capacity ?? null),
        version: cur.version + 1,
        updatedAt: isoNow(),
      };
      EVENT_DETAIL[id] = next;
      const li = EVENTS.findIndex((e) => e.id === id); // keep the list summary in sync
      if (li >= 0) EVENTS[li] = { id: next.id, title: next.title, phase: next.phase, startsAt: next.startsAt };
      const { actions: _actions, ...dubEvent } = next;
      return json(dubEvent);
    }
  }

  if (method === "GET") {
    // events
    if (pathname === "/api/v1/events") return json(page(EVENTS));
    {
      const id = seg(/^\/api\/v1\/events\/([^/]+)\/actions$/);
      if (id) return json(page(EVENT_ACTIONS[id] ?? []));
    }
    {
      // single action (FE3 ActionDetailPage → getAction /api/v1/actions/:id). Seeded so
      // the deep イベント>アクション詳細 screen (and its P2-1 breadcrumb) is reachable in demo.
      const aid = seg(/^\/api\/v1\/actions\/([^/]+)$/);
      if (aid) {
        const found = Object.values(EVENT_ACTIONS).flat().find((a) => a.id === aid);
        return found ? json(found) : notFound(`GET ${pathname}`);
      }
    }
    {
      const id = seg(/^\/api\/v1\/events\/([^/]+)\/section-layout$/);
      if (id) return json(loadDemoSectionLayout(id));
    }
    {
      const id = seg(/^\/api\/v1\/events\/([^/]+)\/apps$/);
      if (id) return EVENTS.some((e) => e.id === id) ? json(demoEventApps(id)) : notFound(`GET ${pathname}`);
    }
    {
      const id = seg(/^\/api\/v1\/events\/([^/]+)$/);
      const ev = id ? EVENT_DETAIL[id] : undefined;
      if (id) return ev ? json({ ...ev, enabledApps: demoEventApps(id).enabledApps }) : notFound(`GET ${pathname}`);
    }
    // tasks
    if (pathname === "/api/v1/tasks") {
      // Honour the scopes the real task-service filters on, so the calendar's 個人/チーム
      // split (担当・依頼 vs チームのタスクを表示) reads true in the demo.
      const q = url.searchParams;
      // 担当チーム (#882): assigneeTeamId (comma list) ORs with assigneeId, like task-service.
      const teamIds = (q.get("assigneeTeamId") ?? "").split(",").filter(Boolean);
      const assigneeOk = (t: task.Task): boolean =>
        (!q.get("assigneeId") && teamIds.length === 0) ||
        (!!q.get("assigneeId") && t.assigneeId === q.get("assigneeId")) ||
        (!!t.assigneeTeamId && teamIds.includes(t.assigneeTeamId));
      const rows = TASKS.filter(
        (t) =>
          assigneeOk(t) &&
          // Older seed rows carry no createdBy; treat them as issued by the demo user.
          (!q.get("createdById") || (t.createdBy ?? ME_ID) === q.get("createdById")) &&
          (!q.get("teamId") || t.teamId === q.get("teamId")),
      );
      return json(page(rows));
    }
    {
      const id = seg(/^\/api\/v1\/tasks\/([^/]+)$/);
      if (id) {
        const t = TASKS.find((x) => x.id === id);
        return t ? json(t) : notFound(`GET ${pathname}`);
      }
    }
    // gantt — the wire key is `eventId` (@dub/types); read it first (the old `event`
    // fallback stays only so a hand-written key never 500s the demo). Parent rows are
    // served with null own-dates (see ganttDtoFor) to mirror gantt-service.
    if (pathname === "/api/v1/gantt") {
      const ev = url.searchParams.get("eventId") ?? url.searchParams.get("event") ?? "evt_1";
      return json(ganttDtoFor(ev));
    }
    if (pathname === "/api/v1/gantt/dependencies") {
      const ev = url.searchParams.get("eventId") ?? url.searchParams.get("event") ?? "evt_1";
      return json(GANTT[ev]?.dependencies ?? []);
    }
    // per-user view state (zoom / collapsed / manual drag order)
    if (pathname === "/api/v1/gantt/views") {
      const ev = url.searchParams.get("eventId") ?? url.searchParams.get("event") ?? "evt_1";
      return json(ganttViewFor(ev));
    }
    // notifications
    if (pathname === "/api/v1/notifications/inbox") {
      const unreadOnly = url.searchParams.get("unreadOnly") === "true";
      return json(page(unreadOnly ? NOTIFICATIONS.filter((n) => n.readAt === null) : NOTIFICATIONS));
    }
    if (pathname === "/api/v1/notifications/inbox/unread-count") {
      return json({ count: NOTIFICATIONS.filter((n) => n.readAt === null).length });
    }
    // 通知設定 (server shape: the overrides the demo user saved, e.g. 新着メール off).
    if (pathname === "/api/v1/notifications/preferences") return json({ userId: "demo", entries: [...DEMO_NOTIF_PREFS.values()] });
    // admin: Notification管理 list (audience='admin' notifications to publish).
    if (pathname === "/api/v1/notifications/manage") {
      return json(page(ADMIN_NOTIFICATIONS.map((a) => ({ ...a }))));
    }
    // mail: received list / detail + the Sent folder are served by the stateful mail
    // store (createMailStore) so read-state and sends persist in-session; only the
    // static thread view stays here.
    {
      const id = seg(/^\/api\/v1\/mail\/threads\/([^/]+)$/);
      if (id) return MAIL_THREAD[id] ? json(MAIL_THREAD[id]) : notFound(`GET ${pathname}`);
    }
    // identity / roster (users, roles, assignments, catalog, audit, mail-status)
    // are served by the stateful roster store (createRosterStore) so the admin
    // console's mutations persist — see createDemoFetch below.
    // chat channels/messages/unread are served by the stateful chat store
    // (createChatStore) so the sidebar renders a full 全体/チーム別/役割別 channel set
    // — mirrors member-service's real 運営チーム names. See createDemoFetch below.
  }

  if (method === "POST") {
    // task create (カレンダーの予定追加 / マイタスク). Appended to the in-memory seed so
    // the new 予定 survives a refetch within the session.
    if (pathname === "/api/v1/tasks" || pathname === "/api/v1/tasks/calendar-events") {
      const b = (body ?? {}) as Partial<task.CreateTaskRequest>;
      if (typeof b.title !== "string" || !b.title.trim()) return notFound(`POST ${pathname}`);
      if (!b.assigneeId && !b.assigneeTeamId) return assigneeRequired(); // 担当は必須 (server rule)
      const now = new Date().toISOString();
      const created: task.Task = {
        version: 1, id: `tsk_demo_${Date.now()}`, eventId: b.eventId ?? null, title: b.title, description: b.description ?? null,
        status: "todo", priority: b.priority ?? "medium", assigneeId: b.assigneeId ?? null, createdBy: ME_ID,
        assigneeTeamId: b.assigneeId ? null : b.assigneeTeamId ?? null,
        requesterId: b.requesterId !== undefined ? b.requesterId : ME_ID, // 依頼者 (#881)
        teamId: b.teamId ?? null, startAt: b.startAt ?? null, dueAt: b.dueAt ?? null, origin: "internal",
        archivedAt: null, createdAt: now, updatedAt: now,
      };
      TASKS.push(created);
      return json(created, 201);
    }
    // mail read + send are served by the stateful mail store (createMailStore).
    if (pathname === "/api/v1/notifications/inbox/read-all") {
      const now = new Date().toISOString();
      for (const n of NOTIFICATIONS) if (n.readAt === null) n.readAt = now;
      return json(null, 204);
    }
    if (pathname === "/api/v1/feedback") {
      return json(recordInquiryDemo(body as notification.CreateFeedbackRequest | null), 201);
    }
    // admin: bulk publish a selection in one request (idempotent, per-item outcomes).
    if (pathname === "/api/v1/notifications/manage/publish-batch") {
      const ids = Array.isArray((body as { ids?: unknown })?.ids) ? ((body as { ids: string[] }).ids) : [];
      const seen = new Set<string>();
      const results: notification.PublishBroadcastBatchItem[] = [];
      let publishedCount = 0, deduplicatedCount = 0, failedCount = 0;
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const r = publishAdminNotificationDemo(id);
        if (!r) { results.push({ id, ok: false, code: "NOTIF_NOTIFICATION_NOT_FOUND" }); failedCount++; continue; }
        results.push({ id, ok: true, deduplicated: r.deduplicated, publishedBroadcastId: r.publishedBroadcastId });
        if (r.deduplicated) deduplicatedCount++; else publishedCount++;
      }
      return json({ results, publishedCount, deduplicatedCount, failedCount });
    }
    // admin: bulk unpublish a selection in one request (idempotent, per-item outcomes).
    if (pathname === "/api/v1/notifications/manage/unpublish-batch") {
      const ids = Array.isArray((body as { ids?: unknown })?.ids) ? ((body as { ids: string[] }).ids) : [];
      const seen = new Set<string>();
      const results: notification.UnpublishBroadcastBatchItem[] = [];
      let retractedCount = 0, noopCount = 0, failedCount = 0;
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const r = unpublishAdminNotificationDemo(id);
        if (!r) { results.push({ id, ok: false, code: "NOTIF_NOTIFICATION_NOT_FOUND" }); failedCount++; continue; }
        const item: notification.UnpublishBroadcastBatchItem = { id, ok: true, retracted: r.retracted };
        if (r.removedBroadcastId) item.removedBroadcastId = r.removedBroadcastId;
        results.push(item);
        if (r.retracted) retractedCount++; else noopCount++;
      }
      return json({ results, retractedCount, noopCount, failedCount });
    }
    // admin: unpublish (retract) one admin notification's broadcast (idempotent). Flips the
    // source row back to unpublished in-session and removes the broadcast from the member
    // inbox, so the optimistic UI is confirmed and a reload keeps the unpublished state.
    {
      const uid = seg(/^\/api\/v1\/notifications\/manage\/([^/]+)\/unpublish$/);
      if (uid) {
        const r = unpublishAdminNotificationDemo(uid);
        return r ? json(r) : notFound(`POST ${pathname}`);
      }
    }
    // admin: publish one admin notification to all members (idempotent). Flips the
    // source row to 公開済み in-session and fans a single members broadcast into the
    // inbox, so the optimistic UI is confirmed and a reload keeps the published state.
    {
      const id = seg(/^\/api\/v1\/notifications\/manage\/([^/]+)\/publish$/);
      if (id) {
        const r = publishAdminNotificationDemo(id);
        return r ? json(r) : notFound(`POST ${pathname}`);
      }
    }
  }

  if (method === "PATCH") {
    // Mark one inbox row read — mutate the seed so GET unread-count (polled every 60s)
    // stays consistent with the optimistic badge.
    {
      const m = /^\/api\/v1\/notifications\/inbox\/([^/]+)\/read$/.exec(pathname);
      if (m) {
        const n = NOTIFICATIONS.find((x) => x.id === m[1]);
        if (n && n.readAt === null) n.readAt = new Date().toISOString();
        return json(null, 204);
      }
    }
    // Restore one inbox row to unread (inverse of /read) — same seed mutation so the
    // demo's "未読に戻す → 未読バッジ復活" survives a poll/reload.
    {
      const m = /^\/api\/v1\/notifications\/inbox\/([^/]+)\/unread$/.exec(pathname);
      if (m) {
        const n = NOTIFICATIONS.find((x) => x.id === m[1]);
        if (n) n.readAt = null;
        return json(null, 204);
      }
    }
    if (pathname === "/api/v1/notifications/preferences") {
      for (const e of ((body as { entries?: notification.PreferenceEntry[] } | null)?.entries ?? [])) DEMO_NOTIF_PREFS.set(e.type, e);
      return json({ userId: "demo", entries: [...DEMO_NOTIF_PREFS.values()] });
    }
    // Persist a bar's window after a leaf move/resize (Notion-style edit). Mutates the task
    // columns + the gantt row so the change survives a refetch/reload (in-session). Returns
    // the updated GanttRow. Parents never reach here (the client blocks a parent resize).
    {
      const rowId = seg(/^\/api\/v1\/gantt\/rows\/([^/]+)$/);
      if (rowId) {
        const b = (body ?? {}) as { startsAt?: string | null; endsAt?: string | null };
        const t = applyScheduleToDemo(rowId, b.startsAt ?? null, b.endsAt ?? null);
        if (!t) return notFound(`PATCH ${pathname}`);
        const row = ganttDtoFor(String(t.eventId)).rows.find((r) => r.taskId === rowId);
        return json(
          row ?? {
            taskId: rowId,
            title: t.title,
            startsAt: b.startsAt ?? null,
            endsAt: b.endsAt ?? null,
            progressPercent: t.status === "done" ? 100 : 0,
            assigneeId: t.assigneeId,
            teamId: t.teamId ?? null,
          },
        );
      }
    }
    // Detail-panel edit (title/status/priority/担当/チーム/開始日/期日). Updates the task and,
    // when the dates change, mirrors them onto the gantt row so the BAR moves immediately.
    {
      const id = seg(/^\/api\/v1\/tasks\/(?:calendar-events\/)?([^/]+)$/);
      if (id) {
        const t = TASKS.find((x) => x.id === id);
        if (!t) return notFound(`PATCH ${pathname}`);
        const b = (body ?? {}) as Partial<task.UpdateTaskRequest>;
        // 担当は必須 (server rule): reject a write that would leave neither a person nor a team.
        const nextPerson = b.assigneeTeamId ? null : b.assigneeId !== undefined ? b.assigneeId : t.assigneeId;
        const nextTeam = b.assigneeId ? null : b.assigneeTeamId !== undefined ? b.assigneeTeamId : t.assigneeTeamId ?? null;
        const onlyVersion = Object.keys(b).every((k) => k === "version");
        if (!onlyVersion && !nextPerson && !nextTeam) return assigneeRequired();
        if (b.title !== undefined) t.title = b.title;
        if (b.description !== undefined) t.description = b.description;
        if (b.status !== undefined) t.status = b.status;
        if (b.priority !== undefined) t.priority = b.priority;
        if (b.assigneeId !== undefined) t.assigneeId = b.assigneeId;
        if (b.assigneeTeamId !== undefined) t.assigneeTeamId = b.assigneeTeamId;
        // 人 XOR チーム (server rule): setting one side clears the other.
        if (b.assigneeId) t.assigneeTeamId = null;
        if (b.assigneeTeamId) t.assigneeId = null;
        if (b.teamId !== undefined) t.teamId = b.teamId;
        const datesChanged = b.startAt !== undefined || b.dueAt !== undefined;
        if (datesChanged) {
          const nextStart = b.startAt !== undefined ? b.startAt : t.startAt ?? null;
          const nextDue = b.dueAt !== undefined ? b.dueAt : t.dueAt ?? null;
          applyScheduleToDemo(id, nextStart ?? null, nextDue ?? null); // bumps version + mirrors row
        } else {
          t.version += 1;
        }
        t.updatedAt = new Date().toISOString();
        return json(t);
      }
    }
  }

  // task archive (カレンダーの予定削除). task-service soft-deletes; the demo drops the row
  // so every list (calendar / マイタスク) stops showing it.
  if (method === "DELETE") {
    const id = seg(/^\/api\/v1\/tasks\/(?:calendar-events\/)?([^/]+)$/);
    if (id) {
      const i = TASKS.findIndex((x) => x.id === id);
      if (i < 0) return notFound(`DELETE ${pathname}`);
      const [gone] = TASKS.splice(i, 1);
      return json({ ...gone!, archivedAt: new Date().toISOString() });
    }
  }

  return null;
}

// ── driveshare: stateful Hackit Drive sharing manager ─────────────────────────
// A tiny in-session store so the Drive sharing manager behaves end-to-end without a
// backend: list files (name filter), list a file's permissions, grant/change/revoke,
// and toggle link (anyone) sharing — all persist in-session (a reload resets). Mirrors
// drive-share-service's mock client seed. No real Drive is touched.
interface DemoDrivePermission {
  id: string;
  type: "user" | "group" | "domain" | "anyone";
  role: "reader" | "commenter" | "writer" | "owner";
  emailAddress: string | null;
  displayName: string | null;
  domain: string | null;
  /** Inherited from an ancestor folder → Drive refuses to change/remove it on this
   *  item (403 cannotDeletePermission); the manager shows it read-only. Optional in the
   *  seed literals (defaults to false in permsView). */
  inherited?: boolean;
}
interface DemoDriveFile {
  id: string;
  name: string;
  mimeType: string;
  ownerName: string;
  modifiedTime: string;
  webViewLink: string;
  /** Parent folder id (null at the shared-drive root). Drives the lazy tree: a
   *  GET /driveshare/files?folderId=X returns exactly the direct children of X. */
  parentId: string | null;
  permissions: DemoDrivePermission[];
}
const DRIVE_FOLDER_MIME_DEMO = "application/vnd.google-apps.folder";

// ── driveshare: the Google accounts Drive can act as (Drive共有 > 設定 > Google アカウント) ──
// No real OAuth in the demo: "add account" returns the SPA's own /driveshare?code&state, which
// stands in for Google's redirect. The list lives in sessionStorage so it survives that
// full-page round-trip. Switch the shown state with ?driveGoogle=connected|none|invalid|
// nocalendar|unconfigured on any demo URL (remembered for the tab).
type DemoDriveGoogleMode = "connected" | "none" | "invalid" | "nocalendar" | "unconfigured";
interface DemoDriveGoogleAccount {
  id: string;
  kind: "connected" | "secret";
  email: string | null;
  connectedAt: string | null;
  connectedBy: string | null;
  active: boolean;
  needsReconnect: boolean;
  calendarMissing?: boolean;
  meetMissing?: boolean;
}
interface DemoDriveGoogleStatus {
  accounts: DemoDriveGoogleAccount[];
  canConnect: boolean;
}
const DEMO_DRIVE_GOOGLE_KEY = "dub-demo:drive-google-accounts";
const DEMO_DRIVE_GOOGLE_STATE_KEY = "dub-demo:drive-google-state";
const DEMO_DRIVE_GOOGLE_HINT_KEY = "dub-demo:drive-google-hint";

function demoDriveGoogleStatus(mode: DemoDriveGoogleMode): DemoDriveGoogleStatus {
  const secret: DemoDriveGoogleAccount = {
    id: "secret",
    kind: "secret",
    email: "hackit@gmail.com",
    connectedAt: null,
    connectedBy: null,
    active: false,
    needsReconnect: false,
  };
  const main: DemoDriveGoogleAccount = {
    id: "dga_demo_main",
    kind: "connected",
    email: "hackit.drive@gmail.com",
    connectedAt: "2026-10-01T09:00:00.000Z",
    connectedBy: "usr_demo_admin",
    active: true,
    needsReconnect: false,
  };
  const sub: DemoDriveGoogleAccount = {
    ...main,
    id: "dga_demo_sub",
    email: "devhub.event@gmail.com",
    connectedAt: "2026-10-05T09:00:00.000Z",
    active: false,
  };
  if (mode === "none") return { accounts: [], canConnect: true };
  if (mode === "invalid") return { accounts: [secret, sub, { ...main, needsReconnect: true }], canConnect: true };
  if (mode === "nocalendar") return { accounts: [secret, sub, { ...main, calendarMissing: true }], canConnect: true };
  if (mode === "unconfigured") return { accounts: [{ ...secret, active: true }], canConnect: false };
  return { accounts: [secret, sub, main], canConnect: true };
}

function createDriveGoogleDemoStore() {
  const storage = (): Storage | null => {
    try {
      return typeof window === "undefined" ? null : window.sessionStorage;
    } catch {
      return null;
    }
  };
  const fromUrl = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("driveGoogle");
  if (fromUrl && ["connected", "none", "invalid", "nocalendar", "unconfigured"].includes(fromUrl)) {
    storage()?.setItem(DEMO_DRIVE_GOOGLE_KEY, JSON.stringify(demoDriveGoogleStatus(fromUrl as DemoDriveGoogleMode)));
  }
  const read = (): DemoDriveGoogleStatus => {
    const raw = storage()?.getItem(DEMO_DRIVE_GOOGLE_KEY);
    return raw ? (JSON.parse(raw) as DemoDriveGoogleStatus) : demoDriveGoogleStatus("connected");
  };
  const write = (next: DemoDriveGoogleStatus) => {
    storage()?.setItem(DEMO_DRIVE_GOOGLE_KEY, JSON.stringify(next));
    return json(next);
  };
  const BASE = "/api/v1/driveshare/google-account";

  function handle(method: string, pathname: string, body: unknown): Response | null {
    if (method === "GET" && pathname === BASE) return json(read());
    if (method === "POST" && pathname === `${BASE}/connect`) {
      const { redirectUri, loginHint } = (body ?? {}) as { redirectUri?: string; loginHint?: string };
      if (!redirectUri) return problem("VALIDATION_FAILED", "redirectUri is required", 400);
      const state = `demo_${Math.random().toString(36).slice(2)}`;
      storage()?.setItem(DEMO_DRIVE_GOOGLE_STATE_KEY, state);
      if (loginHint) storage()?.setItem(DEMO_DRIVE_GOOGLE_HINT_KEY, loginHint);
      else storage()?.removeItem(DEMO_DRIVE_GOOGLE_HINT_KEY);
      return json({ authUrl: `${redirectUri}?code=demo-code&state=${state}` });
    }
    if (method === "POST" && pathname === `${BASE}/callback`) {
      const { state } = (body ?? {}) as { state?: string };
      const expected = storage()?.getItem(DEMO_DRIVE_GOOGLE_STATE_KEY);
      storage()?.removeItem(DEMO_DRIVE_GOOGLE_STATE_KEY);
      if (!state || state !== expected) {
        return problem("VALIDATION_FAILED", "接続の有効期限が切れたか、無効なリクエストです。もう一度「アカウントを追加」からやり直してください。", 400);
      }
      // Like the server: a reconnect (login hint = a registered address) refreshes that row and
      // leaves the selection alone; any other address is a new account and becomes the one in use.
      const hint = storage()?.getItem(DEMO_DRIVE_GOOGLE_HINT_KEY);
      storage()?.removeItem(DEMO_DRIVE_GOOGLE_HINT_KEY);
      const cur = read();
      const known = cur.accounts.find((a) => a.kind === "connected" && a.email === hint);
      if (known) {
        return write({
          ...cur,
          accounts: cur.accounts.map((a) =>
            a.id === known.id ? { ...a, needsReconnect: false, calendarMissing: false, meetMissing: false, connectedAt: new Date().toISOString() } : a,
          ),
        });
      }
      const added: DemoDriveGoogleAccount = {
        id: `dga_demo_${Date.now().toString(36)}`,
        kind: "connected",
        email: `hackit.new${cur.accounts.length}@gmail.com`,
        connectedAt: new Date().toISOString(),
        connectedBy: "usr_demo_admin",
        active: true,
        needsReconnect: false,
      };
      return write({ ...cur, accounts: [...cur.accounts.map((a) => ({ ...a, active: false })), added] });
    }
    if (method === "POST" && pathname === `${BASE}/active`) {
      const { accountId } = (body ?? {}) as { accountId?: string };
      const cur = read();
      if (!cur.accounts.some((a) => a.id === accountId)) return problem("NOT_FOUND", "google account not found", 404);
      return write({ ...cur, accounts: cur.accounts.map((a) => ({ ...a, active: a.id === accountId })) });
    }
    const del = method === "DELETE" ? pathname.match(/^\/api\/v1\/driveshare\/google-account\/accounts\/([^/]+)$/) : null;
    if (del) {
      const cur = read();
      const target = cur.accounts.find((a) => a.id === decodeURIComponent(del[1]!));
      if (!target || target.kind === "secret") return problem("NOT_FOUND", "google account not found", 404);
      if (target.active) {
        return problem("CONFLICT", "使用中のアカウントは削除できません。先に別のアカウントに切り替えてください。", 409);
      }
      return write({ ...cur, accounts: cur.accounts.filter((a) => a.id !== target.id) });
    }
    return null;
  }
  return { handle };
}

// ── calendar meetings (カレンダー > ミーティング) ─────────────────────────────
// Mirrors drive-share-service /meetings: meetings live on the shared Google account with a
// fake Meet link; nothing reaches Google. State lasts for the tab (sessionStorage).
// ?meetingAccount=none|reconnect previews the 未接続 / 再接続 banners.
const DEMO_MEETINGS_KEY = "dub-demo:calendar-meetings";

const DEMO_MEETING_TARGETS: meeting.MeetingTarget[] = [
  { id: "all", name: "全体", memberCount: 9, isMine: true },
  { id: "role_lead", name: "統括", memberCount: 2, isMine: true },
  { id: "role_maintainer", name: "maintainer", memberCount: 3, isMine: false },
  { id: "role_member", name: "member", memberCount: 4, isMine: false },
];

/** JST date `days` from today at hh:mm (UTC ISO). */
function demoJstAt(days: number, hh: number, mm: number): string {
  const jst = new Date(Date.now() + 9 * 3_600_000);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() + days, hh - 9, mm)).toISOString();
}

/** Now minus `min` minutes, on a whole minute (UTC ISO). */
function demoNowMinus(min: number): string {
  return new Date(Math.floor((Date.now() - min * 60_000) / 60_000) * 60_000).toISOString();
}

function demoMeetUrl(): string {
  const r = (n: number) => Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
  return `https://meet.google.com/${r(3)}-${r(4)}-${r(3)}`;
}

function seedMeetings(): meeting.Meeting[] {
  const base = { createdBy: ME_ID as meeting.Meeting["createdBy"], createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z" };
  return [
    {
      ...base,
      id: "mtg_all",
      title: "全体定例",
      description: "今週の進捗共有と来週の予定確認",
      targetId: "all",
      targetName: "全体",
      targets: [{ kind: "all", id: "all", name: "全体" }],
      startsAt: "2026-09-07T12:00:00.000Z", // 月曜 21:00 JST
      durationMinutes: 60,
      recurrence: "weekly",
      until: null,
      meetUrl: "https://meet.google.com/abc-defg-hij",
      htmlLink: "https://calendar.google.com/calendar/event?eid=demo_all",
      attendeeCount: 9,
      trackAttendance: true,
    },
    {
      ...base,
      id: "mtg_lead",
      title: "統括定例",
      description: null,
      targetId: "role_lead",
      targetName: "統括",
      targets: [{ kind: "role", id: "role_lead", name: "統括" }],
      startsAt: "2026-09-10T11:00:00.000Z", // 木曜 20:00 JST
      durationMinutes: 30,
      recurrence: "biweekly",
      until: null,
      meetUrl: "https://meet.google.com/kln-opqr-stu",
      htmlLink: "https://calendar.google.com/calendar/event?eid=demo_lead",
      attendeeCount: 2,
      trackAttendance: true,
    },
    {
      ...base,
      id: "mtg_member_now",
      title: "メンバー定例",
      description: "デモ用: いま開催中（開始10分後）の定例。ダッシュボードの「定例に参加」から参加すると出席になります。",
      targetId: "role_member",
      targetName: "member",
      targets: [{ kind: "role", id: "role_member", name: "member" }],
      startsAt: demoNowMinus(10),
      durationMinutes: 60,
      recurrence: "weekly",
      until: null,
      meetUrl: "https://meet.google.com/mem-bers-now",
      htmlLink: "https://calendar.google.com/calendar/event?eid=demo_member",
      attendeeCount: 3,
      trackAttendance: true,
    },
    {
      ...base,
      id: "mtg_kickoff",
      title: "Hackit 秋 キックオフ",
      description: "会場・広報・審査の担当決め",
      targetId: "role_maintainer",
      targetName: "maintainer、統括 山本",
      targets: [
        { kind: "role", id: "role_maintainer", name: "maintainer" },
        { kind: "person", id: "usr_lead", name: "統括 山本" },
      ],
      startsAt: demoJstAt(3, 19, 0),
      durationMinutes: 90,
      recurrence: "none",
      until: null,
      meetUrl: "https://meet.google.com/vwx-yzab-cde",
      htmlLink: "https://calendar.google.com/calendar/event?eid=demo_kickoff",
      attendeeCount: 4,
      trackAttendance: false,
    },
  ];
}

/** #908 demo: target members Dub could not invite. 鈴木 一郎 has no 名簿 Gmail (every role / 全体
 *  meeting); 新井 翔太 joined maintainer after キックオフ was made and is invited by 参加者を再同期. */
const DEMO_NO_EMAIL = { userId: "usr_carol", name: "鈴木 一郎" } as const;
const DEMO_LATE_JOINER = { userId: "usr_arai", name: "新井 翔太", meetingId: "mtg_kickoff" } as const;
const demoResynced = new Set<string>();

function demoNotInvited(m: meeting.Meeting): meeting.MeetingNotInvitedMember[] {
  const out: meeting.MeetingNotInvitedMember[] = [];
  if (m.id === DEMO_LATE_JOINER.meetingId && !demoResynced.has(m.id)) {
    out.push({ userId: DEMO_LATE_JOINER.userId as meeting.MeetingNotInvitedMember["userId"], name: DEMO_LATE_JOINER.name, reason: "pending" });
  }
  if (meetingValues.targetsOfMeeting(m).some((t) => t.kind !== "person")) {
    out.push({ userId: DEMO_NO_EMAIL.userId as meeting.MeetingNotInvitedMember["userId"], name: DEMO_NO_EMAIL.name, reason: "no_email" });
  }
  return out.sort((a, b) => a.reason.localeCompare(b.reason));
}

/** Invitees of a demo meeting with stable, varied answers per occurrence (as if from Google Calendar).
 *  ?meetingAnswers=unavailable previews the "could not read Google" state. */
function demoMeetingAttendees(m: meeting.Meeting, date: string | null): meeting.ListMeetingAttendeesResponse {
  const unavailable = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("meetingAnswers") === "unavailable";
  const targets = meetingValues.targetsOfMeeting(m);
  const people = DEMO_REGULAR_PEOPLE.filter((p) => meetingValues.isInMeetingTargets({ id: p.userId, roleIds: p.roleIds }, targets));
  const answers: meeting.MeetingResponseStatus[] = ["accepted", "accepted", "declined", "tentative", "accepted", "needsAction"];
  const seed = [...`${m.id}${date ?? ""}`].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  const items: meeting.MeetingAttendee[] = people.map((p, i) => {
    const response = unavailable ? "needsAction" : answers[(seed + i) % answers.length]!;
    return {
      userId: p.userId as meeting.MeetingAttendee["userId"],
      name: p.name,
      email: null,
      response,
      comment: response === "declined" ? "授業と重なっているため欠席します" : null,
    };
  });
  if (m.id === "mtg_kickoff") items.push({ userId: null, name: "協賛企業 ご担当者", email: "sponsor@example.com", response: unavailable ? "needsAction" : "tentative", comment: null });
  if (m.id === DEMO_LATE_JOINER.meetingId && demoResynced.has(m.id)) {
    items.push({ userId: DEMO_LATE_JOINER.userId as meeting.MeetingAttendee["userId"], name: DEMO_LATE_JOINER.name, email: null, response: "needsAction", comment: null });
  }
  const order: meeting.MeetingResponseStatus[] = ["accepted", "tentative", "declined", "needsAction"];
  items.sort((a, b) => order.indexOf(a.response) - order.indexOf(b.response) || a.name.localeCompare(b.name, "ja"));
  return { items, responsesAvailable: !unavailable, notInvited: demoNotInvited(m) };
}

function createMeetingsDemoStore() {
  const storage = (): Storage | null => {
    try {
      return typeof window === "undefined" ? null : window.sessionStorage;
    } catch {
      return null;
    }
  };
  let memory: meeting.Meeting[] | null = null;
  const read = (): meeting.Meeting[] => {
    const raw = storage()?.getItem(DEMO_MEETINGS_KEY);
    if (raw) return JSON.parse(raw) as meeting.Meeting[];
    return (memory ??= seedMeetings());
  };
  const write = (next: meeting.Meeting[]) => {
    memory = next;
    storage()?.setItem(DEMO_MEETINGS_KEY, JSON.stringify(next));
  };
  const account = (): meeting.MeetingAccountState => {
    const mode = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("meetingAccount");
    if (mode === "none") return { email: null, calendarReady: false };
    if (mode === "reconnect") return { email: "hackit.dub@gmail.com", calendarReady: false };
    return { email: "hackit.dub@gmail.com", calendarReady: true };
  };
  /** Targets of a body with names, or null when one is unknown (the service's 400). */
  const resolveTargets = (b: { targets?: unknown; targetId?: unknown }): meeting.MeetingTargetInfo[] | null => {
    const refs = meetingValues.parseMeetingTargets(b);
    if (!refs) return null;
    const out: meeting.MeetingTargetInfo[] = [];
    for (const r of refs) {
      const name = r.kind === "person" ? DEMO_REGULAR_PEOPLE.find((p) => p.userId === r.id)?.name : DEMO_MEETING_TARGETS.find((t) => t.id === r.id)?.name;
      if (!name) return null;
      out.push({ ...r, name });
    }
    return out;
  };
  const invitedCount = (targets: meeting.MeetingTargetRef[]) =>
    DEMO_REGULAR_PEOPLE.filter((p) => meetingValues.isInMeetingTargets({ id: p.userId, roleIds: p.roleIds }, targets)).length;
  const BASE = "/api/v1/meetings";
  const attendance = createAttendanceDemo(read);

  function handle(method: string, pathname: string, body: unknown, url?: URL): Response | null {
    if (!pathname.startsWith(BASE)) return null;
    const att = attendance.handle(method, pathname, body, url);
    if (att) return att;
    if (method === "GET" && pathname === BASE) {
      const res: meeting.ListMeetingsResponse = { items: read(), account: account() };
      return json(res);
    }
    if (method === "GET" && pathname === `${BASE}/targets`) {
      const res: meeting.ListMeetingTargetsResponse = {
        items: DEMO_MEETING_TARGETS,
        people: DEMO_REGULAR_PEOPLE.map((p) => ({ id: p.userId as meeting.MeetingPersonOption["id"], name: p.name })),
      };
      return json(res);
    }
    if (method === "POST" && pathname === `${BASE}/sync`) {
      const res: meeting.SyncMeetingsResponse = {
        syncedAt: new Date().toISOString(),
        meetings: read().length,
        invitedAdded: 1,
        invitedRemoved: 0,
        withoutGoogleAccount: [{ userId: "usr_carol" as meeting.MemberWithoutGoogleAccount["userId"], name: "鈴木 一郎", email: "ichiro@developershub.jp" }],
      };
      return json(res);
    }
    if (method === "POST" && pathname === BASE) {
      const b = (body ?? {}) as Partial<meeting.CreateMeetingRequest>;
      const t = resolveTargets(b);
      if (!b.title?.trim() || !t || !b.startsAt || !b.durationMinutes || !b.recurrence) {
        return problem("VALIDATION_FAILED", "タイトル・対象・日時・所要時間・繰り返しは必須です", 400);
      }
      const now = new Date().toISOString();
      const created: meeting.Meeting = {
        id: `mtg_${Date.now().toString(36)}`,
        title: b.title.trim(),
        description: b.description ?? null,
        targetId: meetingValues.calendarTargetOf(t),
        targetName: t.map((x) => x.name).join("、"),
        targets: t,
        startsAt: b.startsAt,
        durationMinutes: b.durationMinutes,
        recurrence: b.recurrence,
        until: b.recurrence === "none" ? null : (b.until ?? null),
        meetUrl: demoMeetUrl(),
        htmlLink: "https://calendar.google.com/calendar/",
        attendeeCount: invitedCount(t),
        trackAttendance: b.trackAttendance ?? false,
        createdBy: ME_ID as meeting.Meeting["createdBy"],
        createdAt: now,
        updatedAt: now,
      };
      write([...read(), created]);
      // ?meetingCreate=timeout: saved, but the answer is lost like the gateway's 504.
      if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("meetingCreate") === "timeout") {
        return problem("UPSTREAM_TIMEOUT", "Gateway Timeout", 504);
      }
      return json(created, 201);
    }
    const attendeesM = /^\/api\/v1\/meetings\/([^/]+)\/attendees$/.exec(pathname);
    if (method === "GET" && attendeesM) {
      const found = read().find((m) => m.id === decodeURIComponent(attendeesM[1]!));
      if (!found) return problem("NOT_FOUND", "meeting not found", 404);
      return json(demoMeetingAttendees(found, url?.searchParams.get("date") ?? null));
    }
    const minutesM = /^\/api\/v1\/meetings\/([^/]+)\/minutes$/.exec(pathname);
    if (method === "GET" && minutesM) {
      const found = read().find((m) => m.id === decodeURIComponent(minutesM[1]!));
      if (!found) return problem("NOT_FOUND", "meeting not found", 404);
      // The demo has no Meet behind it: nothing read yet (the empty state of the 議事録 section).
      const res: meeting.ListMeetingMinutesResponse = { items: [] };
      return json(res);
    }
    const syncOneM = /^\/api\/v1\/meetings\/([^/]+)\/sync$/.exec(pathname);
    if (method === "POST" && syncOneM) {
      const found = read().find((m) => m.id === decodeURIComponent(syncOneM[1]!));
      if (!found) return problem("NOT_FOUND", "meeting not found", 404);
      const added = found.id === DEMO_LATE_JOINER.meetingId && !demoResynced.has(found.id) ? 1 : 0;
      demoResynced.add(found.id);
      const res: meeting.SyncMeetingResponse = { invitedAdded: added, invitedRemoved: 0, notInvited: demoNotInvited(found) };
      return json(res);
    }
    const one = /^\/api\/v1\/meetings\/([^/]+)$/.exec(pathname);
    if (one) {
      const id = decodeURIComponent(one[1]!);
      const cur = read();
      const found = cur.find((m) => m.id === id);
      if (!found) return problem("NOT_FOUND", "meeting not found", 404);
      if (method === "DELETE") {
        write(cur.filter((m) => m.id !== id));
        return json(null, 204);
      }
      if (method === "PATCH") {
        const b = (body ?? {}) as meeting.UpdateMeetingRequest;
        const t = b.targets !== undefined || b.targetId !== undefined ? resolveTargets(b) : meetingValues.targetsOfMeeting(found);
        if (!t) return problem("VALIDATION_FAILED", "対象が見つかりません", 400);
        const next: meeting.Meeting = {
          ...found,
          ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)),
          description: b.description !== undefined ? b.description ?? null : found.description,
          targetId: meetingValues.calendarTargetOf(t),
          targetName: t.map((x) => x.name).join("、"),
          targets: t,
          attendeeCount: invitedCount(t),
          updatedAt: new Date().toISOString(),
        };
        if (next.recurrence === "none") next.until = null;
        write(cur.map((m) => (m.id === id ? next : m)));
        return json(next);
      }
    }
    return null;
  }
  return { handle, list: read };
}

// ── 定例の出席 (drive-share-service /meetings/:id/join · /me/regulars · /attendance …) ───────
// Mirrors the service: Meet participant records (seeded for past occurrences: full / short stays,
// one unmatched Google account per occurrence, an anonymous guest), Google account links, manual and
// Dub-join records, the threshold and the same precedence (manual > Meet > Dub join). Nothing
// reaches Google. State lasts for the tab (sessionStorage).
//   ?demo_account=hanako@developershub.jp — a member (not linked: the dashboard offers Googleと連携)
//   ?meetApi=missing — the shared account lacks the Meet records scope (再連携が必要)
const DEMO_ATTENDANCE_KEY = "dub-demo:meeting-attendance-v2";
const DEMO_REGULAR_PEOPLE: { userId: string; name: string; email: string; roleIds: string[] }[] = [
  { userId: ME_ID, name: "デモ 管理者", email: "demo@developershub.jp", roleIds: ["role_lead"] },
  { userId: "usr_lead", name: "統括 山本", email: "lead@developershub.jp", roleIds: ["role_lead"] },
  { userId: "usr_bob", name: "佐藤 太郎", email: "taro@developershub.jp", roleIds: ["role_maintainer"] },
  { userId: "usr_emi", name: "山田 恵美", email: "emi@developershub.jp", roleIds: ["role_maintainer"] },
  { userId: "usr_member", name: "一般メンバー 花子", email: "hanako@developershub.jp", roleIds: ["role_member"] },
  { userId: "usr_carol", name: "鈴木 一郎", email: "ichiro@developershub.jp", roleIds: ["role_member"] },
  { userId: "usr_frank", name: "高橋 文人", email: "fumito@developershub.jp", roleIds: ["role_member"] },
];
/** Members whose Google account is linked from the start (佐藤 太郎 and 花子 are not). */
const DEMO_LINKED = ["usr_demo", "usr_lead", "usr_emi", "usr_carol", "usr_frank"];

interface DemoAttendanceState {
  records: (Omit<meeting.AttendanceRecord, "meet"> & { meetingId: string; date: string; source: "manual" | "join" })[];
  participants: (Omit<meeting.MeetParticipant, "userId" | "suggestions"> & { meetingId: string; date: string })[];
  ingests: Record<string, meeting.MeetIngestState>;
  links: Record<string, string>;
  minPercent: number;
  lastRunAt: string | null;
}

function createAttendanceDemo(meetings: () => meeting.Meeting[]) {
  const storage = (): Storage | null => {
    try {
      return typeof window === "undefined" ? null : window.sessionStorage;
    } catch {
      return null;
    }
  };
  const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const jstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const expected = (targetId: string) =>
    DEMO_REGULAR_PEOPLE.filter((p) => targetId === meetingValues.ALL_MEMBERS_TARGET_ID || p.roleIds.includes(targetId));
  const started = (m: meeting.Meeting, from: string, to: string) =>
    meetingValues.occurrenceStarts(m, from, to).filter((o) => Date.parse(o.startsAt) <= Date.now());
  const ended = (m: meeting.Meeting, o: meeting.OccurrenceStart) => Date.parse(o.startsAt) + m.durationMinutes * 60_000 <= Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  function seed(): DemoAttendanceState {
    const st: DemoAttendanceState = { records: [], participants: [], ingests: {}, links: {}, minPercent: meetingValues.DEFAULT_MIN_ATTEND_PERCENT, lastRunAt: null };
    for (const id of DEMO_LINKED) st.links[`g_${id}`] = id;
    const today = jstToday();
    for (const m of meetings()) {
      if (!m.trackAttendance || m.id === "mtg_member_now") continue;
      for (const [i, o] of started(m, addDays(today, -182), today).entries()) {
        if (!ended(m, o)) continue;
        const s = Date.parse(o.startsAt);
        const len = m.durationMinutes * 60;
        expected(m.targetId).forEach((p, j) => {
          const k = (i * 3 + j * 5) % 9;
          if (k === 0) return; // 欠席 (not in the Meet)
          if (k === 1) {
            st.records.push({ meetingId: m.id, date: o.date, userId: p.userId, status: "excused", source: "manual", joinedAt: null, recordedBy: ME_ID, updatedAt: o.startsAt });
            return;
          }
          const short = k === 2; // in the Meet only 8 minutes -> below the threshold
          const join = s + (j % 4) * 60_000;
          const secs = short ? 8 * 60 : len - (j % 4) * 60 - (k % 3) * 60;
          const gid = p.userId === "usr_bob" || p.userId === "usr_member" ? `g_${p.userId}_personal` : `g_${p.userId}`;
          st.participants.push({
            meetingId: m.id,
            date: o.date,
            key: `u:${gid}`,
            kind: "signed_in",
            displayName: p.userId === "usr_bob" ? "佐藤太郎" : p.userId === "usr_member" ? "Hanako (personal)" : p.name,
            googleUserId: gid,
            firstJoin: iso(join),
            lastLeave: iso(join + secs * 1000),
            durationSeconds: secs,
            approx: false,
          });
        });
        st.participants.push({
          meetingId: m.id,
          date: o.date,
          key: `conferenceRecords/demo/participants/guest-${i}`,
          kind: "anonymous",
          displayName: "見学（ゲスト）",
          googleUserId: null,
          firstJoin: iso(s + 5 * 60_000),
          lastLeave: iso(s + 25 * 60_000),
          durationSeconds: 20 * 60,
          approx: false,
        });
        const at = iso(s + (m.durationMinutes + 15) * 60_000);
        st.ingests[`${m.id}|${o.date}`] = { status: "done", ingestedAt: at, error: null };
        if (!st.lastRunAt || at > st.lastRunAt) st.lastRunAt = at;
      }
    }
    return st;
  }
  let memory: DemoAttendanceState | null = null;
  const state = (): DemoAttendanceState => {
    const raw = storage()?.getItem(DEMO_ATTENDANCE_KEY);
    if (raw) return JSON.parse(raw) as DemoAttendanceState;
    return (memory ??= seed());
  };
  const save = (next: DemoAttendanceState) => {
    memory = next;
    storage()?.setItem(DEMO_ATTENDANCE_KEY, JSON.stringify(next));
  };
  const meetReady = () => typeof window === "undefined" || new URLSearchParams(window.location.search).get("meetApi") !== "missing";
  const openOcc = (m: meeting.Meeting) => {
    const today = jstToday();
    return (
      meetingValues.occurrenceStarts(m, addDays(today, -1), addDays(today, 1)).find((o) => {
        const s = Date.parse(o.startsAt);
        return Date.now() >= s - meetingValues.JOIN_WINDOW_BEFORE_MINUTES * 60_000 && Date.now() <= s + m.durationMinutes * 60_000;
      }) ?? null
    );
  };
  const norm = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[\s・._\-()（）]/g, "");

  function report(from: string, to: string): meeting.AttendanceReportResponse {
    const st = state();
    const tally = new Map<string, { expected: number; present: number; excused: number }>();
    const list: meeting.AttendanceMeeting[] = meetings()
      .filter((m) => m.trackAttendance)
      .map((m) => {
        const people = expected(m.targetId);
        const threshold = Math.ceil((m.durationMinutes * 60 * st.minPercent) / 100);
        const occurrences = started(m, from, to)
          .reverse()
          .map((o): meeting.AttendanceOccurrence => {
            const parts = st.participants
              .filter((p) => p.meetingId === m.id && p.date === o.date)
              .map(({ meetingId: _m, date: _d, ...p }) => ({ ...p, userId: p.googleUserId ? st.links[p.googleUserId] ?? null : null }));
            const matched = new Set(parts.map((p) => p.userId).filter((x): x is string => !!x));
            const recs = st.records.filter((r) => r.meetingId === m.id && r.date === o.date);
            const ids = new Set([...recs.map((r) => r.userId), ...matched]);
            const records: meeting.AttendanceRecord[] = [];
            for (const userId of ids) {
              const mine = parts.filter((p) => p.userId === userId);
              const meet: meeting.MeetPresence | null = mine.length
                ? {
                    firstJoin: mine.map((p) => p.firstJoin).sort()[0]!,
                    lastLeave: mine.some((p) => !p.lastLeave) ? null : mine.map((p) => p.lastLeave!).sort().at(-1)!,
                    durationSeconds: mine.reduce((a, p) => a + p.durationSeconds, 0),
                    approx: false,
                  }
                : null;
              const manual = recs.find((r) => r.userId === userId && r.source === "manual");
              const join = recs.find((r) => r.userId === userId && r.source === "join");
              const joinedAt = join?.joinedAt ?? null;
              if (manual) records.push({ userId, status: manual.status, source: "manual", joinedAt, meet, recordedBy: manual.recordedBy, updatedAt: manual.updatedAt });
              else if (meet) records.push({ userId, status: meet.durationSeconds >= threshold ? "present" : "absent", source: "meet_api", joinedAt, meet, recordedBy: null, updatedAt: null });
              else if (join) records.push({ userId, status: "present", source: "join", joinedAt, meet: null, recordedBy: null, updatedAt: join.updatedAt });
            }
            const candidates = people.filter((p) => !matched.has(p.userId));
            return {
              ...o,
              records,
              participants: parts.map((p) => ({
                ...p,
                suggestions:
                  !p.userId && p.kind === "signed_in"
                    ? candidates.filter((c) => norm(c.name) === norm(p.displayName) || norm(p.displayName).includes(norm(c.name.split(/\s+/).at(-1) ?? "~"))).map((c) => ({ userId: c.userId, name: c.name }))
                    : [],
              })),
              ingest: st.ingests[`${m.id}|${o.date}`] ?? null,
            };
          });
        for (const p of people) {
          const t = tally.get(p.userId) ?? { expected: 0, present: 0, excused: 0 };
          t.expected += occurrences.length;
          for (const o of occurrences) {
            const r = o.records.find((x) => x.userId === p.userId);
            if (r?.status === "present") t.present++;
            else if (r?.status === "excused") t.excused++;
          }
          tally.set(p.userId, t);
        }
        return { id: m.id, title: m.title, targetId: m.targetId, targetName: m.targetName, kind: meetingValues.regularKindOf(m.targetId), durationMinutes: m.durationMinutes, recurrence: m.recurrence, expectedUserIds: people.map((p) => p.userId), occurrences };
      });
    const members: meeting.AttendanceMember[] = DEMO_REGULAR_PEOPLE.filter((p) => tally.has(p.userId))
      .map((p) => {
        const t = tally.get(p.userId)!;
        const denom = t.expected - t.excused;
        return { userId: p.userId, name: p.name, email: p.email, ...t, rate: denom > 0 ? t.present / denom : null };
      })
      .sort((a, b) => (a.rate ?? 2) - (b.rate ?? 2) || a.name.localeCompare(b.name, "ja"));
    return { from, to, settings: { minPercent: st.minPercent }, meetApi: { ready: meetReady(), lastRunAt: st.lastRunAt }, meetings: list, members };
  }

  function handle(method: string, pathname: string, body: unknown, url?: URL): Response | null {
    const me = currentAccount().id;
    const P = "/api/v1/meetings";
    if (method === "GET" && pathname === `${P}/me/regulars`) {
      const st = state();
      const person = DEMO_REGULAR_PEOPLE.find((p) => p.userId === me);
      const today = jstToday();
      const items: meeting.MyRegularMeeting[] = person
        ? meetings()
            .filter((m) => m.trackAttendance && (m.targetId === meetingValues.ALL_MEMBERS_TARGET_ID || person.roleIds.includes(m.targetId)))
            .map((m) => {
              const open = openOcc(m);
              const next = open ?? meetingValues.occurrenceStarts(m, today, addDays(today, 62)).find((o) => Date.parse(o.startsAt) > Date.now()) ?? null;
              const attended = !!open && st.records.some((r) => r.meetingId === m.id && r.date === open.date && r.userId === me && r.source === "join");
              return { id: m.id, title: m.title, targetName: m.targetName, kind: meetingValues.regularKindOf(m.targetId), meetUrl: m.meetUrl, next, durationMinutes: m.durationMinutes, joinOpen: !!open, attended };
            })
            .sort((a, b) => Number(b.joinOpen) - Number(a.joinOpen) || (a.next?.startsAt ?? "~").localeCompare(b.next?.startsAt ?? "~"))
        : [];
      return json({ items, googleLinked: Object.values(st.links).includes(me) } satisfies meeting.ListMyRegularMeetingsResponse);
    }
    const joinM = /^\/api\/v1\/meetings\/([^/]+)\/join$/.exec(pathname);
    if (method === "POST" && joinM) {
      const m = meetings().find((x) => x.id === decodeURIComponent(joinM[1]!));
      if (!m) return problem("NOT_FOUND", "meeting not found", 404);
      if (!expected(m.targetId).some((p) => p.userId === me)) return problem("FORBIDDEN", "この定例の対象メンバーではありません。", 403);
      const occ = m.trackAttendance ? openOcc(m) : null;
      if (occ) {
        const st = state();
        if (!st.records.some((r) => r.meetingId === m.id && r.date === occ.date && r.userId === me && r.source === "join")) {
          const now = new Date().toISOString();
          st.records.push({ meetingId: m.id, date: occ.date, userId: me, status: "present", source: "join", joinedAt: now, recordedBy: me, updatedAt: now });
          save(st);
        }
      }
      return json({ meetUrl: m.meetUrl, recordedFor: occ?.date ?? null } satisfies meeting.JoinMeetingResponse);
    }
    if (method === "GET" && pathname === `${P}/attendance`) {
      const to = url?.searchParams.get("to") || jstToday();
      const from = url?.searchParams.get("from") || addDays(to, -83);
      return json(report(from, to));
    }
    if (method === "POST" && pathname === `${P}/attendance/ingest`) {
      if (!meetReady()) return json({ occurrences: 0, participants: 0, complete: true, skipped: "scope_missing" } satisfies meeting.IngestAttendanceResponse);
      const st = state();
      st.lastRunAt = new Date().toISOString();
      save(st);
      return json({ occurrences: 0, participants: 0, complete: true, skipped: null } satisfies meeting.IngestAttendanceResponse);
    }
    if (method === "PUT" && pathname === `${P}/attendance/settings`) {
      const v = Number(((body ?? {}) as Partial<meeting.AttendanceSettings>).minPercent);
      if (!Number.isInteger(v) || v < 1 || v > 100) return problem("VALIDATION_FAILED", "出席とみなす割合は 1〜100% の整数で指定してください。", 400);
      const st = state();
      st.minPercent = v;
      save(st);
      return json({ minPercent: v } satisfies meeting.AttendanceSettings);
    }
    const linkM = /^\/api\/v1\/meetings\/attendance\/links\/([^/]+)$/.exec(pathname);
    if (linkM && (method === "PUT" || method === "DELETE")) {
      const st = state();
      const gid = decodeURIComponent(linkM[1]!);
      if (method === "PUT") {
        const userId = ((body ?? {}) as Partial<meeting.ConfirmParticipantRequest>).userId;
        if (!userId || !DEMO_REGULAR_PEOPLE.some((p) => p.userId === userId)) return problem("VALIDATION_FAILED", "そのメンバーが見つかりません。", 400);
        st.links[gid] = userId;
      } else delete st.links[gid];
      save(st);
      return json({ ok: true });
    }
    const setM = /^\/api\/v1\/meetings\/([^/]+)\/attendance\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (method === "PUT" && setM) {
      const [meetingId, date, userId] = [setM[1]!, setM[2]!, setM[3]!].map(decodeURIComponent) as [string, string, string];
      const status = ((body ?? {}) as meeting.SetAttendanceRequest).status ?? null;
      const st = state();
      st.records = st.records.filter((r) => !(r.meetingId === meetingId && r.date === date && r.userId === userId && r.source === "manual"));
      if (status === null) {
        save(st);
        return json({ record: null } satisfies meeting.SetAttendanceResponse);
      }
      const now = new Date().toISOString();
      st.records.push({ meetingId, date, userId, status, source: "manual", joinedAt: null, recordedBy: me, updatedAt: now });
      save(st);
      return json({ record: { userId, status, source: "manual", joinedAt: null, meet: null, recordedBy: me, updatedAt: now } } satisfies meeting.SetAttendanceResponse);
    }
    if (method === "POST" && pathname === `${P}/me/google-link/start`) {
      // No Google in the demo: come straight back to the return page with a fake code.
      const origin = typeof window === "undefined" ? "https://demo.local" : window.location.origin;
      return json({ authUrl: `${origin}/driveshare?code=demo&state=${meetingValues.GOOGLE_LINK_STATE_PREFIX}demo${Date.now()}` } satisfies meeting.StartGoogleLinkResponse);
    }
    if (method === "POST" && pathname === `${P}/me/google-link/callback`) {
      const st = state();
      // The member's personal Google account (seeded as an unmatched participant) becomes theirs.
      const personal = `g_${me}_personal`;
      st.links[st.participants.some((p) => p.googleUserId === personal) ? personal : `g_${me}`] = me;
      save(st);
      return json({ googleLinked: true });
    }
    return null;
  }
  return { handle };
}

function createDriveShareStore() {
  const owner = (id: string): DemoDrivePermission => ({
    id,
    type: "user",
    role: "owner",
    emailAddress: "hackit@gmail.com",
    displayName: "Hackit 運営",
    domain: null,
  });
  const link = (id: string) => `https://drive.google.com/file/d/${id}/view`;
  const files: DemoDriveFile[] = [
    // ── root (parentId=null): the pre-existing five, unchanged (existing E2E depends on
    //    予算管理 / チラシ being at the top level). ─────────────────────────────────
    {
      id: "fld_root", name: "Hackit 2026 共有", mimeType: DRIVE_FOLDER_MIME_DEMO, ownerName: "Hackit 運営",
      modifiedTime: "2026-08-10T09:00:00Z", webViewLink: link("fld_root"), parentId: null,
      permissions: [owner("perm_1"), { id: "perm_2", type: "user", role: "writer", emailAddress: "staff-a@example.com", displayName: "スタッフA", domain: null }],
    },
    {
      id: "fld_designs", name: "デザイン素材", mimeType: DRIVE_FOLDER_MIME_DEMO, ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T02:30:00Z", webViewLink: link("fld_designs"), parentId: null, permissions: [owner("perm_3")],
    },
    {
      id: "fil_budget", name: "予算管理.xlsx", mimeType: "application/vnd.google-apps.spreadsheet", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T23:10:00Z", webViewLink: link("fil_budget"), parentId: null,
      permissions: [owner("perm_4"), { id: "perm_5", type: "user", role: "reader", emailAddress: "sponsor@example.com", displayName: "協賛担当", domain: null }],
    },
    {
      id: "fil_flyer", name: "当日チラシ.pdf", mimeType: "application/pdf", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-12T01:00:00Z", webViewLink: link("fil_flyer"), parentId: null,
      permissions: [owner("perm_6"), { id: "perm_anyone_flyer", type: "anyone", role: "reader", emailAddress: null, displayName: null, domain: null }],
    },
    {
      id: "fil_runsheet", name: "進行台本.gdoc", mimeType: "application/vnd.google-apps.document", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-12T03:45:00Z", webViewLink: link("fil_runsheet"), parentId: null,
      permissions: [owner("perm_7"), { id: "perm_8", type: "user", role: "commenter", emailAddress: "mc@example.com", displayName: "司会", domain: null }],
    },

    // ── children of fld_root (depth 1) ────────────────────────────────────────────
    {
      id: "fld_sponsors", name: "スポンサー資料", mimeType: DRIVE_FOLDER_MIME_DEMO, ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T05:00:00Z", webViewLink: link("fld_sponsors"), parentId: "fld_root", permissions: [owner("perm_10")],
    },
    {
      id: "fil_schedule", name: "全体スケジュール.gsheet", mimeType: "application/vnd.google-apps.spreadsheet", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T06:00:00Z", webViewLink: link("fil_schedule"), parentId: "fld_root",
      permissions: [
        owner("perm_11"),
        { id: "perm_12", type: "user", role: "reader", emailAddress: "ops@example.com", displayName: "運営", domain: null },
        // Inherited from the parent folder (fld_root): the manager must show these as
        // read-only (継承) and refuse revoke/role-change / link-off, mirroring Drive's
        // real cannotDeletePermission. Drives the drive-revoke-fix E2E.
        { id: "perm_inh_staffa", type: "user", role: "writer", emailAddress: "staff-a@example.com", displayName: "スタッフA", domain: null, inherited: true },
        { id: "perm_inh_anyone", type: "anyone", role: "reader", emailAddress: null, displayName: null, domain: null, inherited: true },
      ],
    },
    // ── children of fld_sponsors (depth 2 — proves nesting beyond one level) ───────
    {
      id: "fil_contract", name: "協賛契約書.pdf", mimeType: "application/pdf", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T07:00:00Z", webViewLink: link("fil_contract"), parentId: "fld_sponsors", permissions: [owner("perm_13")],
    },
    {
      id: "fil_sponsor_deck", name: "協賛メニュー.pdf", mimeType: "application/pdf", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T07:30:00Z", webViewLink: link("fil_sponsor_deck"), parentId: "fld_sponsors", permissions: [owner("perm_14")],
    },

    // ── children of fld_designs (depth 1) ─────────────────────────────────────────
    {
      id: "fld_banners", name: "バナー", mimeType: DRIVE_FOLDER_MIME_DEMO, ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T03:00:00Z", webViewLink: link("fld_banners"), parentId: "fld_designs", permissions: [owner("perm_15")],
    },
    {
      id: "fil_poster", name: "ポスター.png", mimeType: "image/png", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T03:30:00Z", webViewLink: link("fil_poster"), parentId: "fld_designs", permissions: [owner("perm_16")],
    },
    // ── children of fld_banners (depth 2) ─────────────────────────────────────────
    {
      id: "fil_web_banner", name: "Webバナー.png", mimeType: "image/png", ownerName: "Hackit 運営",
      modifiedTime: "2026-08-11T04:00:00Z", webViewLink: link("fil_web_banner"), parentId: "fld_banners", permissions: [owner("perm_17")],
    },
  ];
  const byId = new Map(files.map((f) => [f.id, f]));
  let seq = 100;

  // ── role-based grants (identity roles → whole-role Drive sharing) ─────────────
  // Mirrors drive-share-service's role-grants fan-out: granting a role to a file
  // expands to a Drive permission per role member (memberCount), tracked so revoke
  // can undo them and re-apply can re-sync. roleMembers / ROLE_NAME mirror the
  // identity roster's roles (GET /identity/roles: admin / maintainer / member).
  const ROLE_NAME: Record<string, string> = { role_admin: "admin", role_maintainer: "maintainer", role_member: "member" };
  const roleMembers: Record<string, string[]> = {
    // info@/admin@ are Cloudflare Email-Routing aliases with NO Google account (mirrors
    // the real bug): they ARE shared, but only via an invite, so their access is pending.
    role_admin: ["info@developershub.jp", "admin@developershub.jp"],
    role_maintainer: ["taro@developershub.jp", "araki@developershub.jp", "ikeda@developershub.jp", "ryoma@developershub.jp"],
    // The last address has no Google account AND is invalid: the fan-out applies the
    // others and reports this one as skipped, instead of failing the whole role.
    role_member: ["ichiro@developershub.jp", "jiro@developershub.jp", "ghost-no-account@example.invalid"],
  };
  // Addresses that have no backing Google account → shareable only via an invite
  // (pending). Mirrors real Email-Routing aliases like info@/admin@developershub.jp.
  const NO_GOOGLE_ACCOUNT = new Set(["info@developershub.jp", "admin@developershub.jp"]);
  // 名簿 Gmail: role sharing goes to it instead of the login address (mirrors the service).
  const DEMO_GMAIL: Record<string, string> = { "ikeda@developershub.jp": "ikeda.h@gmail.com" };
  // Login addresses Drive refuses outright (403 cannotInviteNonGoogleUser) while no Gmail is known.
  const REFUSES_NON_GOOGLE = new Set(["ryoma@developershub.jp"]);
  const NO_GMAIL_REASON =
    "Google アカウントの無いアドレスのため共有できません。名簿にこのメンバーの Gmail を登録すると、そのアドレスで共有されます。";
  const shareEmailOf = (email: string): string => DEMO_GMAIL[email] ?? email;
  interface DemoRoleGrant {
    id: string;
    fileId: string;
    roleId: string;
    roleName: string;
    driveRole: "reader" | "commenter" | "writer";
    memberCount: number;
    appliedCount: number;
    grantedBy: string;
    grantedAt: string;
    permIds: string[]; // internal: the fanned-out Drive permission ids on the file
  }
  const roleGrants: DemoRoleGrant[] = [];
  // 「ロールとの差分」 sample: maintainer is 編集 on Hackit 2026 共有, but in Drive someone
  // lowered araki to 閲覧, ikeda (名簿 Gmail) and ryoma (no Gmail) were never shared, and
  // staff-a (no role) still has 編集.
  {
    const root = byId.get("fld_root")!;
    root.permissions.push(
      { id: "perm_role_taro", type: "user", role: "writer", emailAddress: "taro@developershub.jp", displayName: "taro", domain: null },
      { id: "perm_role_araki", type: "user", role: "reader", emailAddress: "araki@developershub.jp", displayName: "araki", domain: null },
    );
    roleGrants.push({
      id: "rg_seed_root", fileId: "fld_root", roleId: "role_maintainer", roleName: "maintainer", driveRole: "writer",
      memberCount: 4, appliedCount: 2, grantedBy: "demo@developershub.jp", grantedAt: "2026-08-10T10:00:00Z",
      permIds: ["perm_role_taro", "perm_role_araki"],
    });
  }
  type FanResult = { skipped: { email: string; reason: string }[]; invited: { email: string }[] };
  const grantView = (g: DemoRoleGrant, extra: Partial<FanResult> = {}) => ({
    id: g.id, fileId: g.fileId, roleId: g.roleId, roleName: g.roleName, driveRole: g.driveRole,
    memberCount: g.memberCount, appliedCount: g.appliedCount, grantedBy: g.grantedBy, grantedAt: g.grantedAt,
    ...(extra.skipped && extra.skipped.length > 0 ? { skipped: extra.skipped } : {}),
    ...(extra.invited && extra.invited.length > 0 ? { invited: extra.invited } : {}),
  });
  // Fan a role's members out onto a file as individual Drive permissions. Mirrors the
  // real service: a malformed email is skipped with a reason; a no-Google-account address
  // is applied but flagged `invited` (pending); the rest apply normally — a partial
  // success, never an all-or-nothing failure.
  const fanOut = (f: DemoDriveFile, g: DemoRoleGrant, emails: readonly string[] = roleMembers[g.roleId] ?? []): FanResult => {
    const skipped: { email: string; reason: string }[] = [];
    const invited: { email: string }[] = [];
    let applied = 0;
    for (const member of emails) {
      const email = shareEmailOf(member);
      if (REFUSES_NON_GOOGLE.has(email)) {
        skipped.push({ email, reason: NO_GMAIL_REASON });
        continue;
      }
      if (!EMAIL_RE.test(email) || email.endsWith(".invalid")) {
        skipped.push({ email, reason: "このメールアドレスとは共有できませんでした（Googleアカウントが無い、または無効なアドレスです）。" });
        continue;
      }
      const id = `perm_role_${seq++}`;
      g.permIds.push(id);
      f.permissions.push({ id, type: "user", role: g.driveRole, emailAddress: email, displayName: email.split("@")[0]!, domain: null });
      applied++;
      if (NO_GOOGLE_ACCOUNT.has(email)) invited.push({ email }); // shared via invite → pending
    }
    g.appliedCount += applied;
    return { skipped, invited };
  };
  const clearFan = (f: DemoDriveFile, g: DemoRoleGrant): void => {
    f.permissions = f.permissions.filter((p) => !g.permIds.includes(p.id));
    g.permIds = [];
  };

  const fileView = (f: DemoDriveFile) => ({
    id: f.id, name: f.name, mimeType: f.mimeType, isFolder: f.mimeType === DRIVE_FOLDER_MIME_DEMO,
    ownerName: f.ownerName, modifiedTime: f.modifiedTime, webViewLink: f.webViewLink,
    linkShared: f.permissions.some((p) => p.type === "anyone"),
  });
  const permsView = (f: DemoDriveFile) => ({ fileId: f.id, permissions: f.permissions.map((p) => ({ ...p, inherited: p.inherited ?? false })) });

  // Mirrors drive-share-service share-drift.ts: role grants (expanded to members) vs Drive.
  const RANK: Record<DemoDrivePermission["role"], number> = { reader: 1, commenter: 2, writer: 3, owner: 4 };
  const driftView = (f: DemoDriveFile) => {
    const grants = roleGrants.filter((g) => g.fileId === f.id);
    const expected = new Map<string, { driveRole: DemoRoleGrant["driveRole"]; roleNames: string[] }>();
    for (const g of grants) {
      for (const member of roleMembers[g.roleId] ?? []) {
        const email = shareEmailOf(member);
        const cur = expected.get(email);
        if (!cur) expected.set(email, { driveRole: g.driveRole, roleNames: [g.roleName] });
        else {
          cur.roleNames.push(g.roleName);
          if (RANK[g.driveRole] > RANK[cur.driveRole]) cur.driveRole = g.driveRole;
        }
      }
    }
    const items: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let matchedCount = 0;
    for (const p of f.permissions) {
      if (p.role === "owner") continue;
      const email = p.type === "user" && p.emailAddress ? p.emailAddress.toLowerCase() : null;
      const exp = email ? expected.get(email) : undefined;
      if (email && exp) seen.add(email);
      if (p.inherited && (!exp || RANK[p.role] >= RANK[exp.driveRole])) {
        if (exp) matchedCount++;
        continue;
      }
      const grantee = { permissionId: p.id, granteeType: p.type, email: p.emailAddress, displayName: p.displayName, domain: p.domain, actualRole: p.role };
      if (!exp) items.push({ kind: "unexpected", ...grantee, expectedRole: null, roleNames: [] });
      else if (RANK[p.role] > RANK[exp.driveRole]) items.push({ kind: "excess_role", ...grantee, expectedRole: exp.driveRole, roleNames: exp.roleNames });
      else if (RANK[p.role] < RANK[exp.driveRole]) items.push({ kind: "insufficient_role", ...grantee, expectedRole: exp.driveRole, roleNames: exp.roleNames });
      else matchedCount++;
    }
    for (const [email, exp] of expected) {
      if (seen.has(email)) continue;
      items.push({ kind: "missing", permissionId: null, granteeType: "user", email, displayName: null, domain: null, actualRole: null, expectedRole: exp.driveRole, roleNames: exp.roleNames });
    }
    return { fileId: f.id, grantCount: grants.length, expectedCount: expected.size, matchedCount, items };
  };

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    const driftMatch = method === "GET" ? /^\/api\/v1\/driveshare\/files\/([^/]+)\/drift$/.exec(pathname) : null;
    if (driftMatch) {
      const f = byId.get(driftMatch[1]!);
      return f ? json(driftView(f)) : notFound(`${method} ${pathname}`);
    }
    // ── role-based grants (matched before the generic file routes) ─────────────
    if (method === "GET" && pathname === "/api/v1/driveshare/role-grants") {
      return json({ items: roleGrants.map((g) => grantView(g)) });
    }
    const reapplyMatch = /^\/api\/v1\/driveshare\/files\/([^/]+)\/role-grants\/([^/]+)\/reapply$/.exec(pathname);
    if (reapplyMatch && method === "POST") {
      const f = byId.get(reapplyMatch[1]!);
      const g = roleGrants.find((x) => x.fileId === reapplyMatch[1]! && x.roleId === decodeURIComponent(reapplyMatch[2]!));
      if (!f || !g) return notFound(`${method} ${pathname}`);
      // Mirrors the service's per-request budget: two members per call, continued by cursor.
      const members = roleMembers[g.roleId] ?? [];
      const from = Number(url.searchParams.get("cursor") ?? 0);
      if (from === 0) {
        clearFan(f, g);
        g.appliedCount = 0;
      }
      const result = fanOut(f, g, members.slice(from, from + 2));
      const next = from + 2;
      return json({
        ...grantView(g, result),
        ...(next < members.length ? { nextCursor: String(next), remaining: members.length - next } : {}),
      });
    }
    const roleGrantItemMatch = /^\/api\/v1\/driveshare\/files\/([^/]+)\/role-grants\/([^/]+)$/.exec(pathname);
    if (roleGrantItemMatch && method === "DELETE") {
      const f = byId.get(roleGrantItemMatch[1]!);
      const roleId = decodeURIComponent(roleGrantItemMatch[2]!);
      const idx = roleGrants.findIndex((x) => x.fileId === roleGrantItemMatch[1]! && x.roleId === roleId);
      if (!f || idx === -1) return notFound(`${method} ${pathname}`);
      clearFan(f, roleGrants[idx]!);
      roleGrants.splice(idx, 1);
      return json({ ok: true });
    }
    const roleGrantsMatch = /^\/api\/v1\/driveshare\/files\/([^/]+)\/role-grants$/.exec(pathname);
    if (roleGrantsMatch) {
      const f = byId.get(roleGrantsMatch[1]!);
      if (!f) return notFound(`${method} ${pathname}`);
      if (method === "GET") return json({ items: roleGrants.filter((g) => g.fileId === f.id).map((g) => grantView(g)) });
      if (method === "POST") {
        const req = body as { roleId?: string; driveRole?: DemoRoleGrant["driveRole"] };
        const roleId = req.roleId ?? "";
        if (!roleId || !(roleId in ROLE_NAME)) return problem("VALIDATION", "unknown roleId", 400);
        if (roleGrants.some((g) => g.fileId === f.id && g.roleId === roleId)) {
          return problem("CONFLICT", "role already granted on this file", 409);
        }
        const emails = roleMembers[roleId] ?? [];
        const g: DemoRoleGrant = {
          id: `rg_${seq++}`, fileId: f.id, roleId, roleName: ROLE_NAME[roleId]!, driveRole: req.driveRole ?? "reader",
          memberCount: emails.length, appliedCount: 0, grantedBy: "demo@developershub.jp", grantedAt: new Date().toISOString(), permIds: [],
        };
        const result = fanOut(f, g);
        roleGrants.push(g);
        return json(grantView(g, result), 201);
      }
    }
    if (method === "GET" && pathname === "/api/v1/driveshare/files") {
      const needle = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const folderId = url.searchParams.get("folderId");
      // search (q) → GLOBAL flat match (parent ignored); else folderId → direct
      // children; else the root level (parentId === null). Mirrors mock-client.ts.
      const scope = needle
        ? files.filter((f) => f.name.toLowerCase().includes(needle))
        : folderId
          ? files.filter((f) => f.parentId === folderId)
          : files.filter((f) => f.parentId === null);
      const matched = scope
        .slice()
        .sort((a, b) => {
          const af = a.mimeType === DRIVE_FOLDER_MIME_DEMO ? 0 : 1;
          const bf = b.mimeType === DRIVE_FOLDER_MIME_DEMO ? 0 : 1;
          return af !== bf ? af - bf : a.name.localeCompare(b.name, "ja");
        });
      return json({ files: matched.map(fileView), nextCursor: null });
    }
    const permsMatch = /^\/api\/v1\/driveshare\/files\/([^/]+)\/permissions$/.exec(pathname);
    if (permsMatch) {
      const f = byId.get(permsMatch[1]!);
      if (!f) return notFound(`${method} ${pathname}`);
      if (method === "GET") return json(permsView(f));
      if (method === "POST") {
        const req = body as { emailAddress?: string; role?: DemoDrivePermission["role"] };
        const perm: DemoDrivePermission = {
          id: `perm_demo_${seq++}`, type: "user", role: req.role ?? "reader",
          emailAddress: req.emailAddress ?? null, displayName: req.emailAddress ? req.emailAddress.split("@")[0]! : null, domain: null,
        };
        f.permissions.push(perm);
        return json({ permission: perm }, 201);
      }
    }
    const permMatch = /^\/api\/v1\/driveshare\/files\/([^/]+)\/permissions\/([^/]+)$/.exec(pathname);
    if (permMatch) {
      const f = byId.get(permMatch[1]!);
      if (!f) return notFound(`${method} ${pathname}`);
      const perm = f.permissions.find((p) => p.id === permMatch[2]!);
      if (method === "PATCH") {
        if (!perm) return notFound(`${method} ${pathname}`);
        if (perm.inherited)
          return problem("FORBIDDEN", "この権限は親フォルダから継承されているため、このファイル単体では変更できません。親フォルダの共有設定で操作してください。", 403);
        perm.role = (body as { role?: DemoDrivePermission["role"] }).role ?? perm.role;
        return json({ permission: { ...perm } });
      }
      if (method === "DELETE") {
        // Mirror Drive's 403 cannotDeletePermission: an inherited permission cannot be
        // removed on this item. (The manager hides the revoke for these rows, so this
        // is defence-in-depth / fidelity for anything that hits the endpoint directly.)
        if (perm?.inherited)
          return problem("FORBIDDEN", "この権限は親フォルダから継承されているため、このファイル単体では剥奪できません。親フォルダの共有設定で操作してください。", 403);
        if (perm) f.permissions = f.permissions.filter((p) => p.id !== perm.id);
        return json({ revoked: true });
      }
    }
    const linkMatch = /^\/api\/v1\/driveshare\/files\/([^/]+)\/link$/.exec(pathname);
    if (linkMatch && method === "PUT") {
      const f = byId.get(linkMatch[1]!);
      if (!f) return notFound(`${method} ${pathname}`);
      const req = body as { enabled?: boolean; role?: DemoDrivePermission["role"] };
      const existing = f.permissions.find((p) => p.type === "anyone");
      // An inherited anyone (link) permission can't be toggled off on this item.
      if (!req.enabled && existing?.inherited)
        return problem("FORBIDDEN", "リンク共有は親フォルダから継承されているため、このファイル単体ではオフにできません。親フォルダの共有設定で操作してください。", 403);
      if (req.enabled) {
        if (existing) existing.role = req.role ?? "reader";
        else f.permissions.push({ id: `perm_anyone_${seq++}`, type: "anyone", role: req.role ?? "reader", emailAddress: null, displayName: null, domain: null });
      } else if (existing) {
        f.permissions = f.permissions.filter((p) => p.id !== existing.id);
      }
      return json(permsView(f));
    }
    return null;
  }

  return { handle };
}

// ── members (運営メンバー管理) ─────────────────────────────────────────────────
// In-memory 運営メンバー store for the demo transport: seeded with a few teams +
// members across all statuses, and full CRUD so add/edit/delete/status/team all
// persist for the session (a reload resets). Mirrors services/member-service's wire
// shapes (/api/v1/members/*).
interface DemoTeam {
  id: string;
  key: string;
  name: string;
  color: string | null;
  description: string | null;
}
// 運営メンバー = 実 API と同じ Member (人物プロフィールは参加届と共通の PersonProfile)。
type DemoMember = Omit<import("@dub/types").member.Member, "status"> & {
  status: "added" | "invited" | "considering" | "on_leave" | "declined";
};

function createMembersStore() {
  let seq = 100;
  const nid = (p: string): string => `${p}_demo_${++seq}`;
  // PDF「全体組織体制図」に寄せた構成: 統括チーム＋色付き5チーム、役割段は roleTitle で表現。
  const teams: DemoTeam[] = [
    { id: "team_hq", key: "soukatsu", name: "統括チーム", color: "#1e3a5f", description: "全体意思決定・進行統制・チーム間調整" },
    { id: "team_dev", key: "dev", name: "開発チーム", color: "#0d9488", description: "運営ツール内製・名簿・当日連絡基盤" },
    { id: "team_ops", key: "ops", name: "当日進行チーム", color: "#2563eb", description: "進行管理・タイムテーブル・人員配置" },
    { id: "team_sponsor", key: "sponsor", name: "スポンサーチーム", color: "#ea580c", description: "協賛打診・メニュー設計・契約" },
    { id: "team_venue", key: "venue", name: "会場チーム", color: "#16a34a", description: "会場・設営・ネットワーク／配信" },
    { id: "team_pr", key: "pr", name: "集客広報チーム", color: "#db2777", description: "LP・SNS・デザイン・広報／集客" },
    { id: "team_corp", key: "houjin", name: "法人チーム", color: "#7c3aed", description: "法人設立・契約・会計／規程" },
    { id: "team_network", key: "network", name: "ネットワークチーム", color: "#0891b2", description: "会場ネットワーク・Wi-Fi・配信回線" },
    { id: "team_legal", key: "legal", name: "法務会計チーム", color: "#475569", description: "規約・契約書の確認・会計" },
  ];
  // デモ用の役職 (実サーバは role_title から推測しない。ここは見本データを埋めるだけ)。
  const demoPosition = (roleTitle: string | null): memberValues.MemberPosition =>
    /代表|統括|オーガナイザー/.test(roleTitle ?? "") ? "organizer" : /リーダー/.test(roleTitle ?? "") ? "leader" : "member";
  const mk = (
    id: string,
    name: string,
    roleTitle: string | null,
    status: DemoMember["status"],
    teamIds: string[],
    i: number,
    contact: string | null = null,
    department: string | null = null,
    grade: string | null = null,
    identityUserId: string | null = null,
    leaderId: string | null = null,
  ): DemoMember => ({
    ...memberValues.emptyPersonProfile(),
    id, orgId: ORG, name, roleTitle, position: demoPosition(roleTitle), status, teamIds, department, grade: memberValues.normalizeGrade(grade ?? "") ?? null,
    identityUserId, leaderId, contact, sortOrder: (i + 1) * 1024, version: 1, createdAt: isoNow(), updatedAt: isoNow(),
  });
  // leaderId で「配下」を明示し、組織図順ソートと「リーダー」列/フォームのリーダー選択を
  // 実データで確認できるようにする。各チームは オーガナイザー → 複数リーダー → 各リーダー
  // 配下の複数メンバー、という階層にして「リーダー配下が一目で分かる」サンプルにしている。
  // ステータス表示は added＝通常(バッジなし)、invited/considering＝「打診中」、on_leave＝
  // 「休み中」、declined＝「辞退」(名簿一覧では既定非表示・辞退者フィルタで参照)。
  const members: DemoMember[] = [
    // 本番の運営名簿と同じくらいの量・形(架空の名前): 9 チーム(法人は組織図に出さない)・58 名(採用済み 4 名を含む)・
    // オーガナイザー 14 / リーダー 14(=班 14)・打診中 5 / 休み中 1 / 未所属 1 / 辞退 1。
    // 本番はリーダー(上長)がほぼ未設定なので、多くのリーダーは leaderId を持たない。
    // 統括 7 — オーガナイザー 5(代表・副代表を含む) + メンバー 2。うち 4 人は法人チームも兼任。
    mk("member_1", "高岡 己太朗", "副代表", "added", ["team_hq", "team_corp"], 0, "kota@developershub.jp", "情報工学科", "3年", ME_ID),
    mk("member_h2", "黒川 誠", "オーガナイザー", "added", ["team_hq"], 1, null, "情報工学科", "3年", null),
    mk("member_h3", "金井 友楽", "代表", "added", ["team_hq", "team_corp"], 2, null, "電気電子工学科", "2年", null),
    mk("member_h4", "三浦 隆", "オーガナイザー", "added", ["team_hq", "team_corp"], 3, null, "経営情報学科", "3年"),
    mk("member_h5", "原田 綾", "オーガナイザー", "added", ["team_hq", "team_corp"], 4, null, "情報工学科", "M1"),
    mk("member_h6", "平野 智", "メンバー", "added", ["team_hq"], 5, null, "情報工学科", "2年"),
    mk("member_h7", "福田 晴", "メンバー", "added", ["team_hq"], 6, null, "経営情報学科", "2年"),
    // 法人 5 — オーガナイザー 4(統括と兼任) + 法人だけのメンバー 1(組織図には出ない)。
    mk("member_c1", "星野 正樹", "メンバー", "added", ["team_corp"], 7, null, "経営情報学科", "M2"),
    // 開発 7 — オーガナイザー 1 / リーダー 2 / メンバー 4(採用済みの 2 人を含む)。
    mk("member_d1", "荒木 大地", "オーガナイザー", "added", ["team_dev"], 8, null, "情報工学科", "M1"),
    mk("member_d2", "阿閉 健", "開発リーダー", "added", ["team_dev"], 9, null, "情報工学科", "3年"),
    mk("member_d3", "池田 学", "メンバー", "added", ["team_dev"], 10, null, "情報工学科", "1年", null, "member_d2"),
    mk("member_d4", "上田 拓真", "メンバー", "added", ["team_dev"], 11, null, "情報工学科", "2年", null, "member_d2"),
    mk("member_d5", "遠藤 涼子", "インフラリーダー", "added", ["team_dev"], 12, null, "情報工学科", "M1"),
    // 当日進行 8 — オーガナイザー 1 / リーダー 4 / メンバー 3(休み中 1・アカウントあり 2)。
    mk("member_o1", "久米 宏", "オーガナイザー", "added", ["team_ops"], 13, null, "機械工学科", "3年"),
    mk("member_o2", "中村 蓮", "進行リーダー", "added", ["team_ops"], 14, null, "経営情報学科", "2年"),
    mk("member_o3", "大野 翼", "メンバー", "on_leave", ["team_ops"], 15, null, "機械工学科", "2年", null, "member_o2"),
    // 高橋・渡辺 はアカウント (メール名簿) あり: 「このイベントに招待」の候補になる確認用。
    mk("member_o4", "高橋 文人", "メンバー", "added", ["team_ops"], 16, null, "機械工学科", "1年", "usr_frank", "member_o2"),
    mk("member_o6", "渡辺 花", "メンバー", "added", ["team_ops"], 17, null, "機械工学科", "2年", "usr_hana", "member_o5"),
    mk("member_o5", "佐々木 誠", "受付リーダー", "added", ["team_ops"], 18, null, "経営情報学科", "3年"),
    mk("member_o7", "安田 光", "誘導リーダー", "added", ["team_ops"], 19, null, "機械工学科", "2年"),
    mk("member_o8", "山口 千里", "配信リーダー", "added", ["team_ops"], 20, null, "電気電子工学科", "2年"),
    // スポンサー 10 — オーガナイザー 1 / リーダー 2 / メンバー 7。
    mk("member_s1", "吉岡 誠一", "オーガナイザー", "added", ["team_sponsor"], 21, null, "経営情報学科", "3年"),
    mk("member_s2", "前田 直樹", "渉外リーダー", "added", ["team_sponsor"], 22, null, "情報工学科", "2年"),
    mk("member_s3", "松島 花", "メンバー", "invited", ["team_sponsor"], 23, null, "電気電子工学科", "1年", null, "member_s2"),
    mk("member_s4", "森 健太", "メンバー", "added", ["team_sponsor"], 24, null, "経営情報学科", "2年", null, "member_s2"),
    mk("member_s5", "今井 美穂", "企画リーダー", "added", ["team_sponsor"], 25, null, "経営情報学科", "2年"),
    mk("member_s6", "内田 康平", "メンバー", "added", ["team_sponsor"], 26, null, "経営情報学科", "1年", null, "member_s5"),
    mk("member_s7", "太田 早紀", "メンバー", "added", ["team_sponsor"], 27, null, "情報工学科", "1年", null, "member_s5"),
    mk("member_s8", "菊地 隼人", "メンバー", "added", ["team_sponsor"], 28, null, "電気電子工学科", "2年"),
    mk("member_s9", "工藤 茜", "メンバー", "added", ["team_sponsor"], 29, null, "経営情報学科", "1年"),
    mk("member_s10", "近藤 勇気", "メンバー", "added", ["team_sponsor"], 30, null, "機械工学科", "2年"),
    // 会場 4 — オーガナイザー 1 + メンバー 3(採用済みの 1 人を含む)。リーダー無し。
    mk("member_v1", "清水 洋介", "オーガナイザー", "added", ["team_venue"], 31, null, "建築学科", "3年"),
    mk("member_2", "佐藤 花子", "会場担当", "added", ["team_venue"], 32, null, "建築学科", "2年", null, "member_v1"),
    mk("member_v3", "田口 涼太", "メンバー", "added", ["team_venue"], 33, null, "建築学科", "1年", null, "member_v1"),
    // ネットワーク 3 — オーガナイザー 1 / リーダー 2(上長が設定済みは 1 人だけ)。
    mk("member_n1", "大西 修", "オーガナイザー", "added", ["team_network"], 34, null, "情報工学科", "3年"),
    mk("member_n3", "川口 隼", "リーダー", "added", ["team_network"], 35, null, "情報工学科", "2年", null, "member_n1"),
    mk("member_n4", "北村 楓", "リーダー", "added", ["team_network"], 36, null, "電気電子工学科", "2年"),
    // 法務会計 2 — オーガナイザー 2 だけ。
    mk("member_l1", "酒井 理恵", "オーガナイザー", "added", ["team_legal"], 37, null, "経営情報学科", "3年"),
    mk("member_l2", "柴田 悟", "オーガナイザー", "invited", ["team_legal"], 38, null, "経営情報学科", "M1"),
    // 集客広報 14 — オーガナイザー 2 人: 組織図でチームの中が 2 グループに横に分かれ、
    // 各グループの下に自分の班が横に並ぶ(白木 → 広報班・デザイン班 / 岡田 → SNS班・LP班)。
    mk("member_e1", "白木 彩", "オーガナイザー", "added", ["team_pr"], 39, null, "メディア情報学科", "3年"),
    mk("member_e10", "岡田 真琴", "オーガナイザー", "added", ["team_pr"], 40, null, "メディア情報学科", "3年"),
    mk("member_e2", "石井 里奈", "広報リーダー", "added", ["team_pr"], 41, null, "メディア情報学科", "2年", null, "member_e1"),
    mk("member_3", "鈴木 一郎", "広報担当", "invited", ["team_pr"], 42, "ichiro@example.com", "メディア情報学科", "1年", null, "member_e2"),
    mk("member_e4", "藤田 直人", "メンバー", "added", ["team_pr"], 43, null, "メディア情報学科", "1年", null, "member_e2"),
    mk("member_e7", "村上 千尋", "メンバー", "added", ["team_pr"], 44, null, "メディア情報学科", "2年", null, "member_e2"),
    mk("member_e5", "中田 桜", "デザインリーダー", "added", ["team_pr"], 45, null, "メディア情報学科", "3年", null, "member_e1"),
    mk("member_e6", "西村 拓", "メンバー", "added", ["team_pr"], 46, null, "メディア情報学科", "2年", null, "member_e5"),
    mk("member_e13", "宮本 楓", "メンバー", "added", ["team_pr"], 47, null, "メディア情報学科", "1年", null, "member_e5"),
    mk("member_e8", "森本 陽太", "SNSリーダー", "added", ["team_pr"], 48, null, "メディア情報学科", "2年", null, "member_e10"),
    mk("member_e9", "長谷川 結衣", "メンバー", "invited", ["team_pr"], 49, null, "メディア情報学科", "1年", null, "member_e8"),
    mk("member_e11", "小野 葵", "LPリーダー", "added", ["team_pr"], 50, null, "メディア情報学科", "2年", null, "member_e10"),
    mk("member_e12", "松井 陽", "メンバー", "added", ["team_pr"], 51, null, "メディア情報学科", "1年", null, "member_e11"),
    // 辞退 — 名簿一覧では既定で隠れ、辞退者フィルタでのみ表示される確認用。
    mk("member_5", "山田 三郎", "デザイン", "declined", [], 52),
    // チーム未割り当て(未所属)のメンバー — 「未所属」を擬似チームにせず控えめに扱うUIの確認用。
    mk("member_6", "田村 未", "メンバー", "invited", [], 53, null, "情報工学科", "1年"),
  ];

  // 運営メンバー per event: 名簿とチームは全体で 1 つ。イベントはそこから運営メンバーと班を選ぶ。
  // evt_1 (北陸ITカンファレンス 2026) = 法人チーム以外の 7 班とその全員、evt_3 (Hackit 秋) = 開発と
  // 集客広報の 2 班と 7 人だけ、evt_2 (運営定例) = まだ誰も選んでいない。
  const eventStaff = new Map<string, { people: Set<string>; teams: Set<string> }>();
  const staffOf = (eventId: string) => {
    let s = eventStaff.get(eventId);
    if (!s) eventStaff.set(eventId, (s = { people: new Set(), teams: new Set() }));
    return s;
  };
  {
    const conf = staffOf("evt_1");
    for (const t of teams) if (t.id !== "team_corp") conf.teams.add(t.id);
    for (const m of members) if (m.teamIds.length === 0 || m.teamIds.some((t) => conf.teams.has(t))) conf.people.add(m.id);
    const hack = staffOf("evt_3");
    for (const t of ["team_dev", "team_pr"]) hack.teams.add(t);
    for (const id of ["member_1", "member_d1", "member_d2", "member_d3", "member_e1", "member_e5", "member_e6"]) hack.people.add(id);
  }
  const staffJson = (eventId: string) => {
    const s = staffOf(eventId);
    return { eventId, personIds: [...s.people].sort(), teamIds: [...s.teams].sort() };
  };
  const enroll = (eventId: unknown, personId: string): void => {
    if (typeof eventId === "string" && eventId !== "") staffOf(eventId).people.add(personId);
  };

  // 本番と同じく、役職(position)を明示していない人が多い(役割の文言から推定される)。
  for (const mem of members) {
    if (/^member_(n|l|s[5-9]|s10|o[78]|h[4-7]|c)/.test(mem.id)) mem.position = null;
  }

  // フリガナ(読み仮名)の seed。参加届からの流入を模して 姓/名 の分割カナを各メンバーへ付与し、
  // 名簿一覧の「フリガナ」列・カナ検索・(fe7 側の)五十音ソートを実データで確認できるようにする。
  const KANA: Record<string, [string, string]> = {
    member_1: ["たかおか", "こたろう"],
    member_h2: ["くろかわ", "まこと"],
    member_h3: ["かない", "りょう"],
    member_h4: ["みうら", "たかし"],
    member_h5: ["はらだ", "あや"],
    member_h6: ["ひらの", "さとし"],
    member_h7: ["ふくだ", "はる"],
    member_c1: ["ほしの", "まさき"],
    member_d1: ["あらき", "だいち"],
    member_d2: ["あとじ", "けん"],
    member_d3: ["いけだ", "まなぶ"],
    member_d4: ["うえだ", "たくま"],
    member_d5: ["えんどう", "りょうこ"],
    member_o1: ["くめ", "ひろし"],
    member_o2: ["なかむら", "れん"],
    member_o3: ["おおの", "つばさ"],
    member_o4: ["たかはし", "ふみと"],
    member_o5: ["ささき", "まこと"],
    member_o6: ["わたなべ", "はな"],
    member_o7: ["やすだ", "ひかる"],
    member_o8: ["やまぐち", "ちさと"],
    member_s1: ["よしおか", "せいいち"],
    member_s2: ["まえだ", "なおき"],
    member_s3: ["まつしま", "はな"],
    member_s4: ["もり", "けんた"],
    member_s5: ["いまい", "みほ"],
    member_s6: ["うちだ", "こうへい"],
    member_s7: ["おおた", "さき"],
    member_s8: ["きくち", "はやと"],
    member_s9: ["くどう", "あかね"],
    member_s10: ["こんどう", "ゆうき"],
    member_v1: ["しみず", "ようすけ"],
    member_2: ["さとう", "はなこ"],
    member_v3: ["たぐち", "りょうた"],
    member_n1: ["おおにし", "おさむ"],
    member_n3: ["かわぐち", "しゅん"],
    member_n4: ["きたむら", "かえで"],
    member_l1: ["さかい", "りえ"],
    member_l2: ["しばた", "さとる"],
    member_e1: ["しらき", "あや"],
    member_e2: ["いしい", "りな"],
    member_3: ["すずき", "いちろう"],
    member_e4: ["ふじた", "なおと"],
    member_e5: ["なかた", "さくら"],
    member_e6: ["にしむら", "たく"],
    member_e7: ["むらかみ", "ちひろ"],
    member_e8: ["もりもと", "ようた"],
    member_e9: ["はせがわ", "ゆい"],
    member_e10: ["おかだ", "まこと"],
    member_e11: ["おの", "あおい"],
    member_e12: ["まつい", "よう"],
    member_e13: ["みやもと", "かえで"],
    member_5: ["やまだ", "さぶろう"],
    member_6: ["たむら", "み"],
  };
  // Gmail (参加届から流入) の seed。アカウント発行メールの確認用: 高岡 は紐付け済み(行から再送)、
  // 鈴木 一郎 / 黒川 誠 は未紐付け(紐付け直後に送信確認が出る)。
  const GMAIL: Record<string, string> = {
    member_1: "takaoka.demo@gmail.com",
    member_3: "suzuki.ichiro@gmail.com",
    member_h2: "kurokawa.dev@gmail.com",
  };
  for (const mem of members) {
    const kana = KANA[mem.id];
    if (GMAIL[mem.id]) mem.gmail = GMAIL[mem.id]!;
    if (kana) {
      mem.lastNameKana = kana[0];
      mem.firstNameKana = kana[1];
    }
  }
  // 名列番号の seed (例 "3EP2-26")。学部生(N年)のみ、学科ごとの仮コード + 連番で付与。
  const DEPT_CODE: Record<string, string> = {
    情報工学科: "EP", 電気電子工学科: "EE", 機械工学科: "MM", 経営情報学科: "MI", 建築学科: "AA", メディア情報学科: "MD",
  };
  members.forEach((mem, i) => {
    const year = mem.grade && mem.grade !== "graduate" ? mem.grade : undefined;
    const code = mem.department ? DEPT_CODE[mem.department] : undefined;
    if (year && code) mem.rosterNumber = `${year}${code}${(i % 3) + 1}-${String(10 + i).padStart(2, "0")}`;
    // 学籍番号の seed (例 "1400980")。半角数字 7 桁の仮番号。
    if (year) mem.studentNumber = `13${String(100 + i * 37).padStart(5, "0")}`;
  });

  // オンボーディング案内の初期項目 (公開ページ /onboarding に並ぶ)。実際の受け入れの流れ:
  // 参加届 → Slack 参加 → 表示名 → アイコン → ミーティング (日時とリンクは meetings 側)。
  const onbAt = "2026-10-01T09:00:00.000Z";
  const onbItem = (n: number, title: string, description: string | null, url: string | null) => ({
    id: `onb_demo_${n}`, title, description, url, sortOrder: n * 1024, createdAt: onbAt, updatedAt: onbAt,
  });
  const onboarding: Array<ReturnType<typeof onbItem>> = [
    onbItem(1, "参加届を出す", "名前・学校のメールアドレス・Gmail を入力して送信してください。運営が確認して名簿に追加します。",
      // 公開フォームは同じオリジンの /participate (demo はどの Worker でも同じ SPA)。
      `${typeof window !== "undefined" ? window.location.origin : "https://example.com"}/participate`),
    onbItem(2, "Slack に参加する", "運営の連絡はすべて Slack で行います。招待リンクから参加してください。", "https://join.slack.com/t/example/shared_invite/demo"),
    onbItem(3, "Slack の表示名を変更する", "「名前（チーム名）」の形にしてください。例: 山田太郎（開発チーム）", null),
    onbItem(4, "Slack のアイコンを設定する", "顔写真でなくても大丈夫です。誰か見分けられる画像にしてください。", null),
  ];
  // ミーティング案内 (teamId null = 全体)。カレンダー招待は送らず、時刻とリンクを見せるだけ。
  const onboardingMeetings: Array<{ teamId: string | null; schedule: string; url: string | null; updatedAt: string }> = [
    { teamId: null, schedule: "10/20(火) 19:00〜20:00", url: "https://meet.google.com/abc-defg-hij", updatedAt: onbAt },
    { teamId: "team_dev", schedule: "毎週水曜 20:00〜", url: "https://meet.google.com/dev-team-mtg", updatedAt: onbAt },
    { teamId: "team_pr", schedule: "毎週木曜 18:30〜", url: "https://meet.google.com/pr-team-mtg", updatedAt: onbAt },
  ];

  // 参加届の回答一覧 (運営専用 GET) が返す提出済みレコード。submit のたびに push され、
  // ここに seed した 2 件で初回から一覧に中身が見える (実ブラウザ E2E 用)。
  const participations: any[] = [
    {
      // 反映済み（過去に管理者が既存に紐付け）— 一覧で「追加済（既存に紐付け）」表示。
      id: "part_seed_1", orgId: ORG, memberId: "member_h2", name: "黒川", normalizedName: "黒川",
      lastName: "黒川", firstName: null, nameKana: "くろかわ", lastNameKana: "くろかわ", firstNameKana: null,
      nameRomaji: "Kurokawa", lastNameRomaji: "Kurokawa", firstNameRomaji: null,
      grade: "3", department: "情報工学科", contact: "kurokawa@school.ac.jp", phone: "090-1111-2222",
      schoolEmail: "kurokawa@school.ac.jp", gmail: "kurokawa.dev@gmail.com", desiredTeamId: "team_hq", position: "leader",
      desiredActivity: "both", note: "統括の手伝いをしたいです。", status: "submitted",
      matchKind: "linked_existing", reviewState: "added", submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
    {
      // 未処理・招待中に該当なし → 「追加する」で新規追加フローを確認できる。
      id: "part_seed_2", orgId: ORG, memberId: null, name: "田中 実", normalizedName: "田中実", eventId: "evt_2",
      lastName: "田中", firstName: "実", nameKana: "たなか みのる", lastNameKana: "たなか", firstNameKana: "みのる",
      nameRomaji: "Tanaka Minoru", lastNameRomaji: "Tanaka", firstNameRomaji: "Minoru",
      grade: "2", department: "電気電子工学科", rosterNumber: "2EE1-15", studentNumber: "1401123", contact: "tanaka@school.ac.jp", phone: "080-3333-4444",
      schoolEmail: "tanaka@school.ac.jp", gmail: "tanaka.minoru@gmail.com", desiredTeamId: "team_pr", position: "member",
      desiredActivity: "event", note: null, status: "submitted",
      matchKind: "created_new", reviewState: "pending", submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
    {
      // 未処理・招待中の「田村 未」(member_6) と氏名一致 → 「追加する」で候補提示→結合(link)を確認できる。
      id: "part_seed_3", orgId: ORG, memberId: null, name: "田村 未", normalizedName: "田村未",
      lastName: "田村", firstName: "未", nameKana: "たむら み", lastNameKana: "たむら", firstNameKana: "み",
      nameRomaji: "Tamura Mi", lastNameRomaji: "Tamura", firstNameRomaji: "Mi",
      grade: "1", department: "情報工学科", rosterNumber: "1EP2-08", studentNumber: "1500456", contact: "tamura@school.ac.jp", phone: "070-5555-6666",
      schoolEmail: "tamura@school.ac.jp", gmail: "tamura.mi@gmail.com", desiredTeamId: "team_pr", position: "member",
      desiredActivity: "dev", note: "招待いただいた者です。", status: "submitted",
      matchKind: "created_new", reviewState: "pending", submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
    {
      // 未処理・招待中「鈴木 一郎」(member_3) の漢字違い「一朗」＋別メール → 自動一致には出ない。
      // 「名簿から手動で紐付け」で検索→選択→link を確認できるユースケース。
      id: "part_seed_4", orgId: ORG, memberId: null, name: "鈴木 一朗", normalizedName: "鈴木一朗",
      lastName: "鈴木", firstName: "一朗", nameKana: "すずき いちろう", lastNameKana: "すずき", firstNameKana: "いちろう",
      nameRomaji: "Suzuki Ichiro", lastNameRomaji: "Suzuki", firstNameRomaji: "Ichiro",
      grade: "1", department: "メディア情報学科", contact: "suzuki.i@school.ac.jp", phone: "070-7777-8888",
      schoolEmail: "suzuki.i@school.ac.jp", gmail: "suzuki.ichiro@gmail.com", desiredTeamId: "team_pr", position: "leader",
      desiredActivity: "event", note: "広報を手伝いたいです。", status: "submitted",
      matchKind: "created_new", reviewState: "pending", submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
  ];


  // ── 人事 (member-service /members/hr/* の demo) ─────────────────────────────
  // ステータスの規則は @dub/types hr (canTransition / requiresJoin) をそのまま使う (本番と同じ判定)。
  // 採用はこの members 配列に在籍メンバーを足し、オンボーディングは上の onboarding 項目をチェックリストに
  // する。全 8 ステータスに 1 人以上いるよう seed する。
  const hrAt = (daysAgo: number, hour = 10): string => {
    const d = new Date(Date.now() - daysAgo * 86_400_000);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  type DemoApplicant = hr.Applicant;
  const applicant = (
    id: string, name: string, stage: hr.ApplicantStage, daysAgo: number,
    extra: Partial<DemoApplicant> = {},
  ): DemoApplicant => ({
    id, name, nameKana: null, email: null, department: null, grade: null, desiredTeamId: null, source: "公開フォーム",
    motivation: null, interviewAt: null, stage, memberId: null, participationId: null, version: 1, createdBy: ME_ID,
    createdAt: hrAt(daysAgo + 3), updatedAt: hrAt(daysAgo), ...extra,
  });
  // 採用済み (名簿にも在籍として入っている) の 3 人: 採用 / オンボーディング調整 / オンボーディング完了。
  members.push(mk("member_hr1", "小林 葵", "メンバー", "added", ["team_dev"], members.length, "aoi@example.com", "情報工学科", "1年"));
  members.push(mk("member_hr2", "佐野 陸", "メンバー", "added", ["team_pr"], members.length, "riku@example.com", "メディア情報学科", "2年"));
  members.push(mk("member_hr3", "高橋 美咲", "メンバー", "added", ["team_venue"], members.length, "misaki@example.com", "建築学科", "1年"));
  members.push(mk("member_hr4", "野村 蓮", "メンバー", "added", ["team_dev"], members.length, "ren@example.com", "情報工学科", "2年"));
  const applicants: DemoApplicant[] = [
    applicant("app_demo_1", "青木 陽向", "scheduling", 1, { nameKana: "あおき ひなた", email: "hinata@example.com", department: "情報工学科", grade: "1年", desiredTeamId: "team_dev", motivation: "運営ツールの開発に関わりたいです。" }),
    applicant("app_demo_2", "井上 さくら", "scheduling", 2, { nameKana: "いのうえ さくら", department: "メディア情報学科", grade: "2年", desiredTeamId: "team_pr", source: "紹介" }),
    applicant("app_demo_3", "宇野 蒼", "interview_set", 2, { nameKana: "うの そう", department: "機械工学科", grade: "1年", desiredTeamId: "team_ops", email: "sou@example.com", interviewAt: hrAt(-3, 18) }),
    applicant("app_demo_4", "江口 結衣", "interviewed", 4, { nameKana: "えぐち ゆい", department: "建築学科", grade: "2年", desiredTeamId: "team_venue", source: "説明会", interviewAt: hrAt(5, 17) }),
    applicant("app_demo_5", "大西 湊", "interviewed", 3, { nameKana: "おおにし みなと", email: "minato@example.com", department: "情報工学科", grade: "2年", desiredTeamId: "team_dev", motivation: "ハッカソンの運営をやってみたい。", interviewAt: hrAt(4, 19) }),
    applicant("app_demo_6", "川村 樹", "rejected", 8, { nameKana: "かわむら いつき", department: "経営情報学科", grade: "3年", interviewAt: hrAt(10, 18) }),
    applicant("app_demo_7", "小林 葵", "hired", 2, { nameKana: "こばやし あおい", email: "aoi@example.com", department: "情報工学科", grade: "1年", desiredTeamId: "team_dev", memberId: "member_hr1", version: 4, interviewAt: hrAt(7, 18) }),
    applicant("app_demo_8", "佐野 陸", "onboarding", 3, { nameKana: "さの りく", email: "riku@example.com", department: "メディア情報学科", grade: "2年", desiredTeamId: "team_pr", memberId: "member_hr2", version: 5, interviewAt: hrAt(12, 18) }),
    applicant("app_demo_9", "高橋 美咲", "onboarded", 6, { nameKana: "たかはし みさき", email: "misaki@example.com", department: "建築学科", grade: "1年", desiredTeamId: "team_venue", memberId: "member_hr3", version: 6, interviewAt: hrAt(20, 18) }),
    applicant("app_demo_10", "千葉 拓海", "withdrawn", 5, { nameKana: "ちば たくみ", department: "電気電子工学科", grade: "1年", source: "紹介" }),
    // 採用後に辞退へ動かした人 (memberId が残る)。
    applicant("app_demo_11", "野村 蓮", "withdrawn", 4, { nameKana: "のむら れん", email: "ren@example.com", department: "情報工学科", grade: "2年", desiredTeamId: "team_dev", memberId: "member_hr4", version: 5, interviewAt: hrAt(11, 18) }),
  ];
  const hrEvents: hr.ApplicantEvent[] = [];
  let hrSeq = 0;
  const hrEvent = (applicantId: string, kind: hr.ApplicantEventKind, fromStage: hr.ApplicantStage | null, toStage: hr.ApplicantStage | null, bodyText: string | null, at: string) =>
    hrEvents.push({ id: `hre_demo_${++hrSeq}`, applicantId, kind, fromStage, toStage, body: bodyText, actorId: ME_ID, createdAt: at });
  const PATH: hr.ApplicantStage[] = ["scheduling", "interview_set", "interviewed"];
  for (const a of applicants) {
    hrEvent(a.id, "created", null, "scheduling", null, a.createdAt);
    const reached = PATH.indexOf(a.stage) >= 0 ? PATH.indexOf(a.stage) : a.stage === "withdrawn" ? 0 : 2;
    for (let i = 1; i <= reached; i++) hrEvent(a.id, "stage", PATH[i - 1]!, PATH[i]!, null, a.createdAt);
    if (a.stage === "rejected") hrEvent(a.id, "stage", "interviewed", "rejected", "今回は見送り", a.updatedAt);
    if (a.stage === "withdrawn") hrEvent(a.id, "stage", "scheduling", "withdrawn", "本人より辞退の連絡", a.updatedAt);
    if (a.memberId) hrEvent(a.id, "joined", "interviewed", "hired", "名簿に新規追加", a.updatedAt);
    if (a.stage === "onboarding") hrEvent(a.id, "stage", "hired", "onboarding", "オンボーディングのチェックで自動更新", a.updatedAt);
    if (a.stage === "onboarded") hrEvent(a.id, "stage", "onboarding", "onboarded", "オンボーディングのチェックで自動更新", a.updatedAt);
  }
  hrEvent("app_demo_2", "note", null, null, "日程候補を 3 つ送付済み・返信待ち", hrAt(1, 12));
  hrEvent("app_demo_3", "note", null, null, "オンライン面談（Meet）で確定", hrAt(2, 12));
  hrEvent("app_demo_5", "note", null, null, "面談: 意欲高い。開発チームで受け入れたい", hrAt(3, 20));
  // 佐野 = 一部チェック済み / 高橋 = 全部チェック済み (完了)。
  const obChecks = new Set<string>(["member_hr2|onb_demo_1", "member_hr2|onb_demo_2"]);
  for (const o of onboarding) obChecks.add(`member_hr3|${o.id}`);

  function hrProgress(memberId: string): hr.OnboardingProgress | null {
    const a = applicants.find((x) => x.memberId === memberId && hr.ROSTER_STAGES.includes(x.stage)) ?? null;
    const person = members.find((m) => m.id === memberId);
    if (!person) return null;
    const checked = onboarding.filter((o) => obChecks.has(`${memberId}|${o.id}`)).map((o) => o.id);
    return {
      memberId, name: person.name, applicantId: a?.id ?? null, stage: a?.stage ?? null, joinedAt: a?.updatedAt ?? null,
      checkedItemIds: checked, total: onboarding.length, done: checked.length,
      completed: onboarding.length > 0 && checked.length === onboarding.length,
    };
  }

  function hrHandle(method: string, pathname: string, body: any): Response | null {
    if (!pathname.startsWith("/api/v1/members/hr/")) return null;
    const err = (code: string, status: number) => json({ error: { code, message: code, retryable: false } }, status);
    const detail = (a: DemoApplicant) => ({ applicant: { ...a }, events: hrEvents.filter((e) => e.applicantId === a.id).map((e) => ({ ...e })) });
    const bump = (a: DemoApplicant) => { a.version += 1; a.updatedAt = new Date().toISOString(); };
    const nowIso = () => new Date().toISOString();
    if (method === "GET" && pathname === "/api/v1/members/hr/applicants") {
      return json({
        applicants: [...applicants].map((a) => {
          const latest = hrEvents.filter((e) => e.applicantId === a.id && e.body).at(-1);
          return { ...a, latestNote: latest?.body ?? null };
        }),
      });
    }
    if (method === "POST" && pathname === "/api/v1/members/hr/applicants") {
      const name = String(body?.name ?? "").trim();
      if (!name) return err("VALIDATION_FAILED", 400);
      const a = applicant(nid("app"), name, "scheduling", 0, {
        nameKana: body?.nameKana ?? null, email: body?.email ?? null, department: body?.department ?? null, grade: body?.grade ?? null,
        desiredTeamId: body?.desiredTeamId ?? null, source: body?.source ?? null, motivation: body?.motivation ?? null,
        interviewAt: body?.interviewAt ?? null,
      });
      a.createdAt = nowIso(); a.updatedAt = a.createdAt;
      applicants.push(a);
      hrEvent(a.id, "created", null, "scheduling", null, a.createdAt);
      return json(detail(a), 201);
    }
    if (method === "GET" && pathname === "/api/v1/members/hr/onboarding") {
      const hired = applicants.filter((a) => a.memberId && hr.ROSTER_STAGES.includes(a.stage));
      return json({
        items: onboarding.map((o) => ({ id: o.id, title: o.title, description: o.description, url: o.url })),
        members: hired.map((a) => hrProgress(a.memberId!)).filter((p): p is hr.OnboardingProgress => p !== null),
      });
    }
    const check = /^\/api\/v1\/members\/hr\/onboarding\/([^/]+)\/items\/([^/]+)$/.exec(pathname);
    if (check && method === "PUT") {
      const [, memberId, itemId] = check as unknown as [string, string, string];
      if (!onboarding.some((o) => o.id === itemId)) return err("MEMBER_ONBOARDING_ITEM_NOT_FOUND", 404);
      if (body?.checked) obChecks.add(`${memberId}|${itemId}`);
      else obChecks.delete(`${memberId}|${itemId}`);
      // 本番と同じ自動ステータス: 1 つ以上で 採用→調整 / 全部で 完了 / 完了から外れたら 調整。
      const before = hrProgress(memberId);
      const a = applicants.find((x) => x.memberId === memberId && hr.ROSTER_STAGES.includes(x.stage));
      if (before && a) {
        const target: hr.ApplicantStage | null = before.completed
          ? a.stage !== "onboarded" ? "onboarded" : null
          : a.stage === "onboarded" || (a.stage === "hired" && before.done > 0) ? "onboarding" : null;
        if (target) {
          const from = a.stage;
          a.stage = target;
          bump(a);
          hrEvent(a.id, "stage", from, target, "オンボーディングのチェックで自動更新", nowIso());
        }
      }
      const p = hrProgress(memberId);
      return p ? json(p) : err("MEMBER_NOT_FOUND", 404);
    }
    const m = /^\/api\/v1\/members\/hr\/applicants\/([^/]+)(?:\/(stage|notes|join))?$/.exec(pathname);
    if (!m) return null;
    const a = applicants.find((x) => x.id === m[1]);
    if (!a) return err("HR_APPLICANT_NOT_FOUND", 404);
    const action = m[2];
    if (!action && method === "GET") return json(detail(a));
    if (!action && method === "DELETE") {
      // 本番と同じ: 採用〜オンボーディング完了の人は 409。
      if (hr.blocksRemoval(a.stage, a.memberId !== null)) return err("HR_APPLICANT_JOINED", 409);
      hrEvent(a.id, "deleted", a.stage, null, null, nowIso());
      applicants.splice(applicants.indexOf(a), 1);
      return json({ ok: true });
    }
    if (!action && method === "PATCH") {
      if (body?.expectedVersion !== a.version) return err("HR_VERSION_CONFLICT", 409);
      Object.assign(a, Object.fromEntries(Object.entries(body ?? {}).filter(([k]) => k !== "expectedVersion")));
      bump(a);
      return json({ ...a });
    }
    if (action === "stage" && method === "POST") {
      if (body?.expectedVersion !== a.version) return err("HR_VERSION_CONFLICT", 409);
      if (!hr.isApplicantStage(body?.stage)) return err("VALIDATION_FAILED", 400);
      if (hr.requiresJoin(body.stage, a.memberId !== null)) return err("HR_JOIN_REQUIRED", 409);
      if (!hr.canTransition(a.stage, body.stage, a.memberId !== null)) return err("HR_INVALID_TRANSITION", 409);
      const from = a.stage;
      a.stage = body.stage;
      bump(a);
      hrEvent(a.id, "stage", from, a.stage, body?.note ?? null, nowIso());
      return json(detail(a));
    }
    if (action === "notes" && method === "POST") {
      const text = String(body?.body ?? "").trim();
      if (!text) return err("VALIDATION_FAILED", 400);
      hrEvent(a.id, "note", null, null, text, nowIso());
      return json(detail(a), 201);
    }
    if (action === "join" && method === "POST") {
      if (a.memberId !== null) return err("HR_INVALID_TRANSITION", 409);
      if (body?.expectedVersion !== a.version) return err("HR_VERSION_CONFLICT", 409);
      let memberId = body?.memberId as string | undefined;
      if (memberId) {
        const p = members.find((x) => x.id === memberId);
        if (!p) return err("VALIDATION_FAILED", 400);
        if (p.status === "invited" || p.status === "considering") p.status = "added";
      } else {
        const created = mk(nid("member"), a.name, "メンバー", "added", a.desiredTeamId ? [a.desiredTeamId] : [], members.length, a.email, a.department, a.grade);
        members.push(created);
        memberId = created.id;
      }
      const from = a.stage;
      a.stage = "hired";
      a.memberId = memberId;
      bump(a);
      enroll(body?.eventId, memberId);
      hrEvent(a.id, "joined", from, "hired", body?.memberId ? "既存の名簿に紐付け" : "名簿に新規追加", nowIso());
      return json({ applicant: { ...a }, memberId });
    }
    return null;
  }

  // 面談結果 (gateway interview-result の demo 版)。応募者ごとに 1 件・2 回目は登録済みを返すだけ。
  // メールは送らず demoOutbox に積む (ローカル確認用: window.__dubDemoHrMails)。
  const hrResults = new Map<string, hrResultValues.InterviewResult>();
  const nowIsoHr = () => new Date().toISOString();
  function hrRegisterResult(
    applicantId: string,
    req: { decision: hrResultValues.InterviewDecision; reason: string; includeReasonInMail: boolean } & hrResultValues.PassPlacement,
    issue: ((displayName: string) => { identityUserId: string; address: string } | Response) | null,
  ): Response {
    const a = applicants.find((x) => x.id === applicantId);
    if (!a) return json({ error: { code: "HR_APPLICANT_NOT_FOUND", message: "応募者が見つかりません", retryable: false } }, 404);
    const done = hrResults.get(applicantId);
    if (done) return json({ result: { ...done }, applicant: { ...a }, alreadyRegistered: true, accountMailSent: false });
    if (!hrResultValues.RESULT_STAGES.includes(a.stage)) {
      return json({ error: { code: "HR_RESULT_NOT_ELIGIBLE", message: "面談確定・面談済みの人だけ登録できます", retryable: false } }, 409);
    }
    if (!a.email) return json({ error: { code: "HR_RESULT_NO_EMAIL", message: "応募者のメールアドレスが無いため結果を送れません", retryable: false } }, 409);
    let issued: { identityUserId: string; address: string } | null = null;
    let memberId: string | null = null;
    // 合格の所属 (member-service と同じ確認: 組織のチーム・在籍中のメンバーでなければ 400)。省略 = 希望チーム・上長なし。
    const placeTeams = req.decision === "pass" && req.teamIds !== undefined ? [...new Set(req.teamIds)] : null;
    const placeLeader = req.decision === "pass" && req.leaderId ? req.leaderId : null;
    if (placeTeams?.some((t) => !teams.some((x) => x.id === t))) {
      return json({ error: { code: "VALIDATION_FAILED", message: "存在しないチームが選ばれています", retryable: false, details: [{ field: "teamIds", reason: "unknown_team" }] } }, 400);
    }
    if (placeLeader && !members.some((m) => m.id === placeLeader)) {
      return json({ error: { code: "VALIDATION_FAILED", message: "上長が名簿にいません", retryable: false, details: [{ field: "leaderId", reason: "unknown_member" }] } }, 400);
    }
    if (req.decision === "pass") {
      const made = issue ? issue(a.name) : null;
      if (made instanceof Response) return made;
      issued = made;
      const created = mk(nid("member"), a.name, "メンバー", "added", placeTeams ?? (a.desiredTeamId ? [a.desiredTeamId] : []), members.length, a.email, a.department, a.grade, issued?.identityUserId ?? null, placeLeader);
      members.push(created);
      memberId = created.id;
      enroll(req.eventId, memberId);
    }
    const from = a.stage;
    a.stage = hrResultValues.DECISION_STAGE[req.decision];
    if (memberId) a.memberId = memberId;
    a.version += 1;
    a.updatedAt = nowIsoHr();
    hrEvent(a.id, memberId ? "joined" : "stage", from, a.stage, `面談結果: ${hrResultValues.DECISION_LABELS[req.decision]}（${req.reason}）`, nowIsoHr());
    const origin = typeof window === "undefined" ? "https://demo.local" : window.location.origin;
    const mail = hrResultValues.renderResultMail({
      decision: req.decision,
      name: a.name,
      reason: req.includeReasonInMail ? req.reason : null,
      address: issued?.address ?? null,
      teamNames: memberId ? teams.filter((t) => members.find((m) => m.id === memberId)?.teamIds.includes(t.id)).map((t) => t.name) : null,
      appUrl: `${origin}/`,
      participationUrl: `${origin}${hrFormValues.participationPrefillPath(hrFormValues.participationPrefill(a, null))}`,
      onboardingUrl: `${origin}${hrResultValues.PUBLIC_ONBOARDING_PATH}`,
    });
    demoHrOutbox.push({ to: a.email, ...mail });
    const result: hrResultValues.InterviewResult = {
      id: nid("hir"), applicantId, decision: req.decision, reason: req.reason, includeReasonInMail: req.includeReasonInMail, status: "done",
      issuedAddress: issued?.address ?? null, issuedIdentityUserId: issued?.identityUserId ?? null, issuedMemberId: memberId,
      mailSentAt: nowIsoHr(), createdBy: ME_ID, createdAt: nowIsoHr(), completedAt: nowIsoHr(),
    };
    hrResults.set(applicantId, result);
    return json({ result, applicant: { ...a }, alreadyRegistered: false, accountMailSent: req.decision === "pass" }, 201);
  }

  const overview = () => json({ teams: teams.map((t) => ({ ...t })), members: members.map((m) => ({ ...m, teamIds: [...m.teamIds] })) });

  const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  function handle(method: string, pathname: string, _url: URL, body: any): Response | null {
    const hrRes = hrHandle(method, pathname, body);
    if (hrRes) return hrRes;
    if (method === "GET" && pathname === "/api/v1/members/overview") return overview();
    if (method === "GET" && pathname === "/api/v1/members/org-overview") {
      return json({ teams: teams.map((t) => ({ ...t })), members: members.map((m) => memberValues.toOrgChartMember(m)) });
    }
    // canonical team list other apps read
    if (method === "GET" && pathname === "/api/v1/members/teams") return json({ teams: teams.map((t) => ({ ...t })) });
    // チーム単位メンション用 (self-scoped): チーム一覧 + ログイン中アカウントの所属。
    if (method === "GET" && pathname === "/api/v1/members/me/mention-teams") {
      const me = members.find((m) => m.identityUserId === ME_ID);
      return json({ teams: teams.map((t) => ({ ...t })), myTeamIds: [...(me?.teamIds ?? [])] });
    }

    // 運営メンバー per event (member-service と同じ形: id の一覧だけ・入れる/外すは冪等)。
    let ev = /^\/api\/v1\/members\/events\/([^/]+)\/staff$/.exec(pathname);
    if (ev && method === "GET") return json(staffJson(decodeURIComponent(ev[1]!)));
    ev = /^\/api\/v1\/members\/events\/([^/]+)\/(people|teams)\/([^/]+)$/.exec(pathname);
    if (ev && (method === "PUT" || method === "DELETE")) {
      const eventId = decodeURIComponent(ev[1]!);
      const id = decodeURIComponent(ev[3]!);
      const isPerson = ev[2] === "people";
      if (method === "PUT" && !(isPerson ? members.some((x) => x.id === id) : teams.some((x) => x.id === id))) {
        return notFound(`${method} ${pathname}`);
      }
      const set = isPerson ? staffOf(eventId).people : staffOf(eventId).teams;
      if (method === "PUT") set.add(id);
      else set.delete(id);
      return json(staffJson(eventId));
    }
    // このイベントに招待 (member-service と同じ: アカウントのある人だけ・すぐ入る・本人へ通知)。
    ev = /^\/api\/v1\/members\/events\/([^/]+)\/invitations$/.exec(pathname);
    if (ev && method === "POST") {
      const eventId = decodeURIComponent(ev[1]!);
      const mem = members.find((x) => x.id === body?.personId);
      if (!mem) return notFound(`${method} ${pathname}`);
      if (!mem.identityUserId) {
        return json({ error: { code: "VALIDATION_FAILED", message: "アカウントの無い人は招待できません。参加届から入ってもらってください", retryable: false } }, 400);
      }
      if (staffOf(eventId).people.has(mem.id)) {
        return json({ error: { code: "MEMBER_EVENT_ALREADY_STAFF", message: "すでにこのイベントの運営メンバーです", retryable: false } }, 409);
      }
      staffOf(eventId).people.add(mem.id);
      const title = (typeof body?.eventTitle === "string" && body.eventTitle.trim()) || "イベント";
      // デモは 1 人で見るので、招待された本人宛ての通知をこの受信箱にも出して文面を確認できるようにする。
      NOTIFICATIONS.unshift({
        id: nid("ntf"), type: "member.event_invited", title: `「${title}」の運営に招待されました`,
        body: `「${title}」の運営メンバーに追加されました。開いてイベントを確認してください。（デモ: ${mem.name}さん宛ての通知）`,
        readAt: null, createdAt: new Date().toISOString(), resourceType: "event", resourceId: eventId,
      });
      return json({ staff: staffJson(eventId), notified: true });
    }

    // teams
    if (method === "POST" && pathname === "/api/v1/members/teams") {
      const name = String(body?.name ?? "");
      const t: DemoTeam = { id: nid("team"), key: slug(body?.key ?? name) || `team-${teams.length + 1}`, name, color: body?.color ?? null, description: body?.description ?? null };
      teams.push(t);
      if (typeof body?.eventId === "string" && body.eventId) staffOf(body.eventId).teams.add(t.id);
      return json(t, 201);
    }
    let m = /^\/api\/v1\/members\/teams\/([^/]+)$/.exec(pathname);
    if (m) {
      const t = teams.find((x) => x.id === decodeURIComponent(m![1]!));
      if (!t) return notFound(`${method} ${pathname}`);
      if (method === "PATCH") {
        if (body?.name !== undefined) t.name = String(body.name);
        if (body?.key !== undefined) t.key = slug(body.key) || t.key;
        if (body?.color !== undefined) t.color = body.color ?? null;
        if (body?.description !== undefined) t.description = body.description ?? null;
        return json(t);
      }
      if (method === "DELETE") {
        teams.splice(teams.indexOf(t), 1);
        for (const mem of members) mem.teamIds = mem.teamIds.filter((id) => id !== t.id);
        for (const st of eventStaff.values()) st.teams.delete(t.id);
        return json({ ok: true });
      }
    }

    // people
    // 人物プロフィール項目は実サーバと同じ共通ルール (parsePersonProfilePatch) で検証する。
    const parseProfile = (): Partial<import("@dub/types").member.PersonProfile> | null => {
      const r = memberValues.parsePersonProfilePatch((body ?? {}) as Record<string, unknown>);
      return r.errors.length > 0 ? null : r.value;
    };
    const invalidBody = (): Response =>
      json({ error: { code: "VALIDATION_FAILED", message: "invalid", retryable: false } } satisfies ErrorResponse, 400);
    const composeName = (a: string | null | undefined, b: string | null | undefined): string =>
      [a, b].filter((x): x is string => !!x && x.length > 0).join(" ");
    if (method === "POST" && pathname === "/api/v1/members/people") {
      const profile = parseProfile();
      const newName = composeName(profile?.lastName, profile?.firstName) || String(body?.name ?? "").trim();
      if (!profile || !newName) return invalidBody();
      const mem: DemoMember = {
        ...memberValues.emptyPersonProfile(),
        ...profile,
        id: nid("member"), orgId: ORG,
        name: newName,
        roleTitle: body?.roleTitle ?? null,
        position: memberValues.isMemberPosition(body?.position) ? body.position : null,
        status: body?.status ?? "added", teamIds: Array.isArray(body?.teamIds) ? [...body.teamIds] : [],
        identityUserId: null,
        leaderId: body?.leaderId ?? null,
        contact: body?.contact ?? null,
        sortOrder: (members.length + 1) * 1024, version: 1,
        createdAt: isoNow(), updatedAt: isoNow(),
      };
      members.push(mem);
      enroll(body?.eventId, mem.id);
      return json(mem, 201);
    }
    // reverse lookup: member linked to an identity user (offboarding fan-out, #1/#2).
    m = /^\/api\/v1\/members\/people\/by-identity\/([^/]+)$/.exec(pathname);
    if (m && method === "GET") {
      const iid = decodeURIComponent(m[1]!);
      const mem = members.find((x) => x.identityUserId === iid);
      return json({ member: mem ? { ...mem, teamIds: [...mem.teamIds] } : null });
    }
    // 情報不足の催促。デモでは通知を作らず、応答だけ返す。
    m = /^\/api\/v1\/members\/people\/([^/]+)\/profile-reminder$/.exec(pathname);
    if (m && method === "POST") {
      const mem = members.find((x) => x.id === decodeURIComponent(m![1]!));
      if (!mem) return notFound(`${method} ${pathname}`);
      return json({ deduplicated: false, missing: memberValues.missingProfileKeys(mem) });
    }
    // link / unlink to an identity account (#1).
    m = /^\/api\/v1\/members\/people\/([^/]+)\/identity-link$/.exec(pathname);
    if (m && method === "POST") {
      const mem = members.find((x) => x.id === decodeURIComponent(m![1]!));
      if (!mem) return notFound(`${method} ${pathname}`);
      if (typeof body?.version === "number" && body.version !== mem.version) {
        const err: ErrorResponse = { error: { code: "MEMBER_VERSION_CONFLICT", message: "version conflict", retryable: false } };
        return json(err, 409);
      }
      const target = body?.identityUserId ?? null;
      if (target !== null && members.some((x) => x.id !== mem.id && x.identityUserId === target)) {
        const err: ErrorResponse = { error: { code: "MEMBER_IDENTITY_ALREADY_LINKED", message: "この account は既に別のメンバーに紐付いています", retryable: false } };
        return json(err, 409);
      }
      mem.identityUserId = target;
      mem.version += 1;
      mem.updatedAt = isoNow();
      return json({ ...mem, teamIds: [...mem.teamIds] });
    }
    m = /^\/api\/v1\/members\/people\/([^/]+)\/org$/.exec(pathname);
    if (m && method === "PATCH") {
      const mem = members.find((x) => x.id === decodeURIComponent(m![1]!));
      if (!mem) return notFound(`${method} ${pathname}`);
      if (typeof body?.version === "number" && body.version !== mem.version) {
        const err: ErrorResponse = { error: { code: "MEMBER_VERSION_CONFLICT", message: "version conflict", retryable: false } };
        return json(err, 409);
      }
      if (body?.roleTitle !== undefined) mem.roleTitle = body.roleTitle ?? null;
      if (body?.position !== undefined) mem.position = memberValues.isMemberPosition(body.position) ? body.position : null;
      if (body?.status !== undefined) mem.status = body.status;
      if (body?.teamIds !== undefined) mem.teamIds = Array.isArray(body.teamIds) ? [...body.teamIds] : [];
      if (body?.leaderId !== undefined) mem.leaderId = body.leaderId ?? null;
      mem.version += 1;
      return json(memberValues.toOrgChartMember(mem));
    }
    m = /^\/api\/v1\/members\/people\/([^/]+)$/.exec(pathname);
    if (m) {
      const mem = members.find((x) => x.id === decodeURIComponent(m![1]!));
      if (!mem) return notFound(`${method} ${pathname}`);
      if (method === "PATCH") {
        if (typeof body?.version === "number" && body.version !== mem.version) {
          const err: ErrorResponse = { error: { code: "MEMBER_VERSION_CONFLICT", message: "version conflict", retryable: false } };
          return json(err, 409);
        }
        const profile = parseProfile();
        if (!profile) return invalidBody();
        Object.assign(mem, profile);
        if (body?.name !== undefined) mem.name = String(body.name);
        if ("lastName" in profile || "firstName" in profile) mem.name = composeName(mem.lastName, mem.firstName) || mem.name;
        if (body?.roleTitle !== undefined) mem.roleTitle = body.roleTitle ?? null;
        if (body?.position !== undefined) mem.position = memberValues.isMemberPosition(body.position) ? body.position : null;
        if (body?.status !== undefined) mem.status = body.status;
        if (body?.teamIds !== undefined) mem.teamIds = Array.isArray(body.teamIds) ? [...body.teamIds] : [];
        if (body?.leaderId !== undefined) mem.leaderId = body.leaderId ?? null;
        if (body?.identityUserId !== undefined) mem.identityUserId = body.identityUserId ?? null;
        if (body?.contact !== undefined) mem.contact = body.contact ?? null;
        if (typeof body?.sortOrder === "number") mem.sortOrder = body.sortOrder;
        mem.version += 1;
        mem.updatedAt = isoNow();
        return json({ ...mem, teamIds: [...mem.teamIds] });
      }
      if (method === "DELETE") {
        members.splice(members.indexOf(mem), 1);
        return json({ ok: true });
      }
    }

    // 参加届 (participation): B案 — 提出は記録するだけで名簿へは反映しない (reviewState=
    // "pending")。名簿への反映は管理者が回答一覧で確定する (candidates/resolve)。これは
    // member-service の挙動と一致する。
    const norm = (s: string): string => s.normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
    const recordParticipation = (): { participation: any } => {
      const compose = (a: unknown, b: unknown): string =>
        [a, b].map((x) => (typeof x === "string" ? x.trim() : "")).filter((x) => x.length > 0).join(" ");
      const profile = { ...memberValues.emptyPersonProfile(), ...(parseProfile() ?? {}) };
      const { lastName, firstName, lastNameKana, firstNameKana, lastNameRomaji, firstNameRomaji } = profile;
      const name = (compose(lastName, firstName) || String(body?.name ?? "")).trim();
      const nameKana: string | null = compose(lastNameKana, firstNameKana) || body?.nameKana || null;
      const nameRomaji: string | null = compose(lastNameRomaji, firstNameRomaji) || body?.nameRomaji || null;
      const target = norm(name);
      const existing = participations.find((p) => p.normalizedName === target);
      const participation = {
        ...profile,
        id: existing?.id ?? nid("part"), orgId: ORG, memberId: existing?.memberId ?? null, name, normalizedName: target,
        nameKana, nameRomaji,
        contact: body?.contact ?? null,
        schoolEmail: profile.schoolEmail ?? "", gmail: profile.gmail ?? "",
        desiredTeamId: body?.desiredTeamId ?? null,
        eventId: typeof body?.eventId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(body.eventId) ? body.eventId : null,
        position: memberValues.isMemberPosition(body?.position) ? body.position : null,
        status: "submitted", matchKind: existing?.matchKind ?? "created_new", reviewState: existing?.reviewState ?? "pending",
        submittedBy: ME_ID, submittedAt: isoNow(), createdAt: existing?.createdAt ?? isoNow(), updatedAt: isoNow(),
      };
      if (existing) participations[participations.indexOf(existing)] = participation;
      else participations.unshift(participation);
      // 反映済みの人の再提出 (別のイベントへの参加届) は、そのイベントの運営メンバーにだけ入れる。
      if (participation.reviewState === "added" && participation.memberId && participation.eventId) {
        enroll(participation.eventId, participation.memberId);
      }
      return { participation };
    };

    // PUBLIC (unauthenticated) submit — the form posts here. 記録のみ・最小応答。
    if (method === "POST" && pathname === "/api/v1/public/participation") {
      const school = String(body?.schoolEmail ?? "").trim();
      const gm = String(body?.gmail ?? "").trim();
      const emailRe = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
      const composedName = [body?.lastName, body?.firstName]
        .map((x) => (typeof x === "string" ? x.trim() : ""))
        .filter((x) => x.length > 0)
        .join(" ");
      const hasName = composedName.length > 0 || String(body?.name ?? "").trim().length > 0;
      const badPosition = body?.position != null && body.position !== "" && !memberValues.isMemberPosition(body.position);
      if (!hasName || !emailRe.test(school) || !emailRe.test(gm) || !parseProfile() || badPosition) {
        const err: ErrorResponse = { error: { code: "VALIDATION_FAILED", message: "invalid", retryable: false } };
        return json(err, 400);
      }
      recordParticipation();
      return json({ accepted: true }, 200);
    }

    // Authenticated submit (back-compat): participation echo, member は反映前なので null。
    if (method === "POST" && pathname === "/api/v1/members/participation") {
      const { participation } = recordParticipation();
      return json({ participation, member: null, matchKind: participation.matchKind }, 201);
    }

    // 運営専用の回答一覧 (identity:read はデモでは全許可)。最新順で返す。
    if (method === "GET" && pathname === "/api/v1/members/participation") {
      return json({ participations: participations.map((p) => ({ ...p })) });
    }

    // 突合候補 (招待中/検討中で 氏名正規化 or 学校メール/Gmail 一致)。
    const candMatch = pathname.match(/^\/api\/v1\/members\/participation\/([^/]+)\/candidates$/);
    if (method === "GET" && candMatch) {
      const p = participations.find((x) => x.id === decodeURIComponent(candMatch[1]!));
      if (!p) return json({ error: { code: "MEMBER_PARTICIPATION_NOT_FOUND", message: "not found", retryable: false } }, 404);
      const wantEmails = new Set([p.schoolEmail, p.gmail].filter(Boolean).map((e: string) => e.trim().toLowerCase()));
      const candidates = members
        .filter((m) => m.status === "invited" || m.status === "considering")
        .map((m) => {
          const emails = [m.schoolEmail, m.gmail, m.contact].filter(Boolean).map((e) => String(e).trim().toLowerCase());
          const matchedBy: Array<"email" | "name"> = [];
          if (emails.some((e) => wantEmails.has(e))) matchedBy.push("email");
          if (norm(m.name) === p.normalizedName) matchedBy.push("name");
          return { memberId: m.id, name: m.name, status: m.status, schoolEmail: m.schoolEmail, gmail: m.gmail, version: m.version, matchedBy };
        })
        .filter((c) => c.matchedBy.length > 0)
        .sort((a, b) => (b.matchedBy.includes("email") ? 2 : 0) + (b.matchedBy.includes("name") ? 1 : 0) - ((a.matchedBy.includes("email") ? 2 : 0) + (a.matchedBy.includes("name") ? 1 : 0)));
      return json({ candidates });
    }

    // 反映確定 (link/create/skip/unlink) — roster を書き換え、組織図に重複なく反映する。
    const resMatch = pathname.match(/^\/api\/v1\/members\/participation\/([^/]+)\/resolve$/);
    if (method === "POST" && resMatch) {
      const p = participations.find((x) => x.id === decodeURIComponent(resMatch[1]!));
      if (!p) return json({ error: { code: "MEMBER_PARTICIPATION_NOT_FOUND", message: "not found", retryable: false } }, 404);
      const action = body?.action;
      // 省略 = この参加届を出したイベント (実サーバと同じ)。null = どこにも入れない。
      const resolveEventId = body?.eventId === undefined ? p.eventId : body.eventId;
      if (action === "skip") {
        p.reviewState = "skipped"; p.memberId = null; p.updatedAt = isoNow();
        return json({ participation: { ...p }, member: null });
      }
      if (action === "unlink") {
        // 実サーバと同じく紐付けだけ解除し、名簿メンバーには触れない。
        p.reviewState = "pending"; p.memberId = null; p.updatedAt = isoNow();
        return json({ participation: { ...p }, member: null });
      }
      if (action === "link") {
        const mem = members.find((m) => m.id === body?.memberId);
        if (!mem) return json({ error: { code: "MEMBER_NOT_FOUND", message: "not found", retryable: false } }, 404);
        // 二重紐付け防止: 同一メンバーが別の参加届に反映済みなら 409。
        const clash = participations.find((o) => o.id !== p.id && o.memberId === mem.id && o.reviewState === "added");
        if (clash) return json({ error: { code: "MEMBER_PARTICIPATION_ALREADY_LINKED", message: "already linked", retryable: false } }, 409);
        if (mem.status === "invited" || mem.status === "considering") mem.status = "added";
        if (p.desiredTeamId && !mem.teamIds.includes(p.desiredTeamId)) mem.teamIds.push(p.desiredTeamId);
        if (mem.contact === null) mem.contact = p.schoolEmail;
        if (mem.position == null && p.position) mem.position = p.position;
        // 人物プロフィール項目は空欄だけ参加届で補完 (実サーバの fillEmptyProfile と同じ)。
        for (const k of memberValues.PERSON_PROFILE_KEYS) {
          if (mem[k] == null && p[k]) (mem as Record<string, unknown>)[k] = p[k];
        }
        mem.version += 1; mem.updatedAt = isoNow();
        p.memberId = mem.id; p.matchKind = "linked_existing"; p.reviewState = "added"; p.updatedAt = isoNow();
        enroll(resolveEventId, mem.id);
        return json({ participation: { ...p }, member: { ...mem, teamIds: [...mem.teamIds] } });
      }
      if (action === "create") {
        const created: DemoMember = {
          ...memberValues.pickPersonProfile(p),
          id: nid("member"), orgId: ORG, name: p.name, roleTitle: null, position: p.position ?? null, status: "added", identityUserId: null, leaderId: null,
          teamIds: p.desiredTeamId ? [p.desiredTeamId] : [],
          contact: p.contact ?? p.schoolEmail,
          sortOrder: (members.length + 1) * 1024, version: 1, createdAt: isoNow(), updatedAt: isoNow(),
        };
        members.push(created);
        enroll(resolveEventId, created.id);
        p.memberId = created.id; p.matchKind = "created_new"; p.reviewState = "added"; p.updatedAt = isoNow();
        return json({ participation: { ...p }, member: { ...created, teamIds: [...created.teamIds] } });
      }
      return json({ error: { code: "VALIDATION_FAILED", message: "invalid action", retryable: false } }, 400);
    }

    // オンボーディング案内 (管理タブ + 公開ページ)。検証は member-service と同じ共通関数。
    const onboardingList = () => ({ items: onboarding.map((o) => ({ ...o })) });
    const teamOrder = new Map(teams.map((t, i) => [t.id, i]));
    const meetingList = () =>
      onboardingMeetings
        .filter((m) => m.teamId === null || teamOrder.has(m.teamId))
        .sort((a, b) => (a.teamId === null ? -1 : b.teamId === null ? 1 : teamOrder.get(a.teamId)! - teamOrder.get(b.teamId)!))
        .map((m) => ({ ...m }));
    if (method === "GET" && (pathname === "/api/v1/members/onboarding" || pathname === "/api/v1/public/onboarding")) {
      return json({
        ...onboardingList(),
        teams: teams.map((t) => ({ id: t.id, name: t.name, color: t.color })),
        meetings: meetingList(),
      });
    }
    const invalid = (fields: string[]) =>
      json({ error: { code: "VALIDATION_FAILED", message: "invalid", retryable: false, details: { fields } } }, 400);
    if (method === "PUT" && pathname === "/api/v1/members/onboarding/meetings") {
      const { value, errors } = memberValues.parseOnboardingMeetingInput(body ?? {});
      if (errors.length > 0) return invalid(errors);
      if (value.teamId !== null && !teamOrder.has(value.teamId)) {
        return json({ error: { code: "MEMBER_TEAM_NOT_FOUND", message: "not found", retryable: false } }, 404);
      }
      const at = onboardingMeetings.findIndex((m) => m.teamId === value.teamId);
      if (at >= 0) onboardingMeetings.splice(at, 1);
      if (value.schedule !== null) {
        onboardingMeetings.push({ teamId: value.teamId, schedule: value.schedule, url: value.url, updatedAt: isoNow() });
      }
      return json({ meetings: meetingList() });
    }
    if (method === "POST" && pathname === "/api/v1/members/onboarding") {
      const { value, errors } = memberValues.parseOnboardingItemInput(body ?? {});
      if (errors.length > 0) return invalid(errors);
      const now = isoNow();
      const last = onboarding[onboarding.length - 1];
      const item = {
        id: nid("onb"), title: value.title as string, description: value.description ?? null, url: value.url ?? null,
        sortOrder: (last?.sortOrder ?? 0) + 1024, createdAt: now, updatedAt: now,
      };
      onboarding.push(item);
      return json({ ...item }, 201);
    }
    if (method === "POST" && pathname === "/api/v1/members/onboarding/reorder") {
      const ids: unknown = body?.ids;
      const known = new Set(onboarding.map((o) => o.id));
      if (!Array.isArray(ids) || ids.length !== onboarding.length || new Set(ids).size !== ids.length || !ids.every((x) => known.has(x))) {
        return invalid(["ids"]);
      }
      const byId = new Map(onboarding.map((o) => [o.id, o]));
      const next = ids.map((id: string, i: number) => ({ ...byId.get(id)!, sortOrder: (i + 1) * 1024, updatedAt: isoNow() }));
      onboarding.splice(0, onboarding.length, ...next);
      return json(onboardingList());
    }
    const onbMatch = pathname.match(/^\/api\/v1\/members\/onboarding\/([^/]+)$/);
    if (onbMatch) {
      const item = onboarding.find((o) => o.id === decodeURIComponent(onbMatch[1]!));
      if (!item) return json({ error: { code: "MEMBER_ONBOARDING_ITEM_NOT_FOUND", message: "not found", retryable: false } }, 404);
      if (method === "PATCH") {
        const { value, errors } = memberValues.parseOnboardingItemInput(body ?? {}, true);
        if (errors.length > 0) return invalid(errors);
        Object.assign(item, value, { updatedAt: isoNow() });
        return json({ ...item });
      }
      if (method === "DELETE") {
        onboarding.splice(onboarding.indexOf(item), 1);
        return json({ ok: true });
      }
    }

    return null;
  }

  /** 運営メンバー linked to a login (アカウント発行メールの宛先解決用). */
  function findByIdentity(identityUserId: string): DemoMember | undefined {
    return members.find((x) => x.identityUserId === identityUserId);
  }

  // アカウント設定 (GET/POST /api/v1/me/participation): ログイン中アカウントに紐付いた名簿の
  // 行そのものを読み書きする (member-service と同じく 本人の情報 + 連絡先 だけ編集可)。
  function selfEntry(identityUserId: string, method: string, body: any): Response {
    let mem = findByIdentity(identityUserId);
    if (method === "POST") {
      const r = memberValues.parsePersonProfilePatch((body ?? {}) as Record<string, unknown>);
      if (r.errors.length > 0) {
        return json({ error: { code: "VALIDATION_FAILED", message: "invalid", retryable: false } } satisfies ErrorResponse, 400);
      }
      if (!mem) {
        mem = {
          ...memberValues.emptyPersonProfile(),
          id: nid("member"), orgId: ORG, name: "", roleTitle: null, status: "added", teamIds: [],
          identityUserId, leaderId: null, contact: null,
          sortOrder: (members.length + 1) * 1024, version: 1, createdAt: isoNow(), updatedAt: isoNow(),
        };
        members.push(mem);
      }
      Object.assign(mem, r.value);
      if (body?.contact !== undefined) mem.contact = typeof body.contact === "string" && body.contact.trim() ? body.contact.trim() : null;
      mem.name = [mem.lastName, mem.firstName].filter((x) => !!x).join(" ") || mem.name || (mem.gmail ?? mem.schoolEmail ?? "").split("@")[0] || "メンバー";
      mem.version += 1;
      mem.updatedAt = isoNow();
    }
    if (!mem) return json({ ...memberValues.emptyPersonProfile(), contact: null, operations: null });
    const leader = mem.leaderId ? members.find((x) => x.id === mem!.leaderId) : undefined;
    return json({
      ...memberValues.pickPersonProfile(mem),
      contact: mem.contact,
      operations: {
        name: mem.name,
        roleTitle: mem.roleTitle,
        status: mem.status,
        teams: teams.filter((t) => mem!.teamIds.includes(t.id)).map((t) => ({ id: t.id, name: t.name, color: t.color })),
        leaderName: leader?.name ?? null,
      },
    });
  }

  /** 参加届からの発行の対象: 参加届に紐付いた追加済の名簿行で、まだアカウントの無い人だけ。 */
  function onboardTarget(participationId: string): { participation: any; member: DemoMember } | Response {
    const p = participations.find((x) => x.id === participationId);
    if (!p) return json({ error: { code: "MEMBER_PARTICIPATION_NOT_FOUND", message: "not found", retryable: false } }, 404);
    const mem = p.reviewState === "added" ? members.find((m) => m.id === p.memberId) : undefined;
    if (!mem) return json({ error: { code: "MEMBER_ONBOARD_NOT_ADDED", message: "参加届がまだ運営メンバーに追加されていません", retryable: false } }, 409);
    if (mem.identityUserId) return json({ error: { code: "MEMBER_ONBOARD_ALREADY_HAS_ACCOUNT", message: "この人には既にアカウントがあります", retryable: false } }, 409);
    return { participation: p, member: mem };
  }
  function linkOnboarded(mem: DemoMember, identityUserId: string): DemoMember {
    mem.identityUserId = identityUserId;
    mem.version += 1;
    mem.updatedAt = isoNow();
    return { ...mem, teamIds: [...mem.teamIds] };
  }

  return { handle, findByIdentity, selfEntry, onboardTarget, linkOnboarded, hrRegisterResult, listTeams: () => teams.map((t) => ({ id: t.id, name: t.name, color: t.color })) };
}

// ── LP管理 → 流入URL / ログ管理 ────────────────────────────────────────────────
// Answers the wire contract frozen in features/lp/lpApi.tsx:
//   GET   /api/v1/lp/stats      ?from&to&includeBots&source
//   GET   /api/v1/lp/site-traffic ?from&to&referrer
//   GET   /api/v1/lp/visits     ?from&to&source&cursor&limit
//   GET   /api/v1/lp/links      ?from&to
//   POST  /api/v1/lp/links      ?from&to   { name, slug }   409 on duplicate slug
//   PATCH /api/v1/lp/links/:id  ?from&to   { active }
//   GET   /api/v1/lp/publish
//   POST  /api/v1/lp/publish  { versionId }   400 on unknown version
// The visit log is GENERATED (not hand-listed) so every range (7/30/90日) has
// believable data, but from a FIXED seed — the same demo URL always shows the same
// numbers, so a reviewer can compare two loads and screenshots stay meaningful.
// Issued links are in-session mutable: a reviewer can really issue one and see it
// appear (0 visits — the demo never fabricates hits for a brand-new link).

/** 発行する URL の土台。features/lp/lpLinks.ts の LP_BASE_URL / LP_TRACKING_PARAM と一致させる
 *  （import しないのは demo-seed を feature 非依存に保つため。ズレたら lp.test.tsx が落ちる）。 */
const DEMO_LP_URL = "https://hokuriku-it-conf.com";
const DEMO_LP_PARAM = "utm_source";

type DemoLpLink = {
  id: string;
  name: string;
  slug: string;
  url: string;
  active: boolean;
  createdAt: string;
};

type DemoLpLinkStats = { visits: number; uniques: number; lastVisitAt: string | null };

type DemoLpVisit = {
  id: string;
  linkId: string | null;
  source: string;
  lpVersion: string | null;
  path: string | null;
  referrerHost: string | null;
  country: string | null;
  device: "mobile" | "desktop" | "bot" | "unknown";
  kind: "redirect" | "ingest";
  occurredAt: string;
  /** Demo-only: the pseudo visitor this hit belongs to, used to derive 一意訪問者. */
  visitorId: string;
};

/** 流入元の配合。weight = 相対的な出やすさ。referrer は「その流入元なら普通こう来る」ホスト。 */
const DEMO_LP_SOURCES: { key: string; label: string; weight: number; referrer: string | null; mobileBias: number }[] = [
  { key: "instagram", label: "Instagram", weight: 32, referrer: "l.instagram.com", mobileBias: 0.92 },
  { key: "x", label: "X(旧Twitter)", weight: 21, referrer: "t.co", mobileBias: 0.78 },
  { key: "line", label: "LINE", weight: 12, referrer: null, mobileBias: 0.95 },
  { key: "google", label: "Google検索", weight: 14, referrer: "www.google.com", mobileBias: 0.55 },
  { key: "flyer", label: "チラシQR", weight: 8, referrer: null, mobileBias: 0.98 },
  { key: "poster", label: "ポスターQR", weight: 5, referrer: null, mobileBias: 0.98 },
  { key: "mail", label: "案内メール", weight: 4, referrer: null, mobileBias: 0.35 },
  // 流入URLを経由しない素の到達。linkId が付かないのでこれだけ kind="ingest"。
  { key: "direct", label: "直接アクセス", weight: 4, referrer: null, mobileBias: 0.5 },
];

const DEMO_LP_DAYS = 90;

/** サイト全体のアクセス（Cloudflare Web Analytics）の demo 値。本番の実測値（2026-09-28〜10-10）を
 *  そのまま固定で持つ: 本番に出した時に見える数字と demo を一致させるため。 */
const DEMO_LP_SITE_DAYS: Record<string, [pageViews: number, visits: number]> = {
  "2026-09-28": [10, 10],
  "2026-10-01": [82, 45],
  "2026-10-02": [29, 18],
  "2026-10-03": [10, 4],
  "2026-10-04": [7, 1],
  "2026-10-05": [2, 2],
  "2026-10-06": [4, 2],
  "2026-10-07": [12, 10],
  "2026-10-08": [8, 8],
  "2026-10-09": [1, 1],
  "2026-10-10": [2, 1],
};
const DEMO_LP_SITE_REFERRERS: { key: string; label: string; pageViews: number; visits: number }[] = [
  { key: "hokuriku-it-conf.com", label: "サイト内の移動", pageViews: 62, visits: 0 },
  { key: "direct", label: "直接アクセス", pageViews: 27, visits: 27 },
  { key: "t.co", label: "X (Twitter)", pageViews: 24, visits: 24 },
  { key: "m.facebook.com", label: "Facebook", pageViews: 14, visits: 14 },
  { key: "www.google.com", label: "Google 検索", pageViews: 10, visits: 10 },
  { key: "camp-fire.jp", label: "CAMPFIRE", pageViews: 9, visits: 9 },
  { key: "l.instagram.com", label: "Instagram", pageViews: 3, visits: 3 },
  { key: "www.bing.com", label: "Bing 検索", pageViews: 3, visits: 3 },
];

/** 決定的な擬似乱数 (mulberry32)。Math.random を使うとリロードの度に数字が変わり、
 *  「さっき見た画面」と比較できなくなるので使わない。 */
function demoLpRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function demoLpDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function createLpStore() {
  const rnd = demoLpRandom(20260928);
  const pickSource = (): (typeof DEMO_LP_SOURCES)[number] => {
    const total = DEMO_LP_SOURCES.reduce((s, x) => s + x.weight, 0);
    let r = rnd() * total;
    for (const s of DEMO_LP_SOURCES) {
      r -= s.weight;
      if (r <= 0) return s;
    }
    return DEMO_LP_SOURCES[0]!;
  };

  const visits: DemoLpVisit[] = [];
  const today = new Date();
  today.setHours(23, 59, 0, 0);
  let seq = 0;

  for (let back = DEMO_LP_DAYS - 1; back >= 0; back -= 1) {
    const day = new Date(today.getTime() - back * 24 * 60 * 60 * 1000);
    // 直近ほど多い（告知が進むほど伸びる）＋週末が跳ねる、という素直な形にする。
    const recency = 1 + (DEMO_LP_DAYS - back) / DEMO_LP_DAYS; // 1.0 → 2.0
    const weekend = day.getDay() === 0 || day.getDay() === 6 ? 1.35 : 1;
    const count = Math.max(1, Math.round((6 + rnd() * 10) * recency * weekend));

    for (let i = 0; i < count; i += 1) {
      const src = pickSource();
      const isBot = rnd() < 0.06;
      const hour = 8 + Math.floor(rnd() * 15); // 8時〜22時台に寄せる
      const at = new Date(day);
      at.setHours(hour, Math.floor(rnd() * 60), 0, 0);
      seq += 1;
      visits.push({
        id: `lpv_${String(seq).padStart(5, "0")}`,
        linkId: src.key === "direct" ? null : `lnk_${src.key}`,
        source: src.key,
        lpVersion: "v3.4",
        path: "/",
        referrerHost: src.referrer,
        country: rnd() < 0.96 ? "JP" : rnd() < 0.5 ? "TW" : "US",
        device: isBot ? "bot" : rnd() < src.mobileBias ? "mobile" : "desktop",
        kind: src.key === "direct" ? "ingest" : "redirect",
        occurredAt: at.toISOString(),
        // 3割は再訪（同じ visitorId を引き当てる）。のべ訪問 > 一意訪問者 になる。
        visitorId: `vis_${Math.floor(rnd() * Math.max(40, seq * 0.7))}`,
      });
    }
  }
  // 生ログは新しい順。
  visits.sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : a.occurredAt > b.occurredAt ? -1 : 0));

  /** from/to は「日の閉区間」。occurredAt のローカル日キーで挟む（UTC に倒すと JST の
   *  深夜帯が前日に落ちて、運営の見ている「今日」とズレるため）。 */
  const inRange = (v: DemoLpVisit, from: string, to: string): boolean => {
    const key = demoLpDayKey(new Date(v.occurredAt));
    return key >= from && key <= to;
  };

  const bucket = (
    rows: DemoLpVisit[],
    keyOf: (v: DemoLpVisit) => string,
    labelOf: (key: string) => string,
  ): { key: string; label: string; visits: number; uniques: number }[] => {
    const byKey = new Map<string, { visits: number; visitors: Set<string> }>();
    for (const v of rows) {
      const k = keyOf(v);
      const cur = byKey.get(k) ?? { visits: 0, visitors: new Set<string>() };
      cur.visits += 1;
      cur.visitors.add(v.visitorId);
      byKey.set(k, cur);
    }
    return [...byKey.entries()]
      .map(([key, c]) => ({ key, label: labelOf(key), visits: c.visits, uniques: c.visitors.size }))
      .sort((a, b) => b.visits - a.visits);
  };

  const sourceLabelOf = (key: string): string => DEMO_LP_SOURCES.find((s) => s.key === key)?.label ?? key;
  const deviceLabelOf = (key: string): string =>
    ({ mobile: "スマホ", desktop: "PC", bot: "bot", unknown: "不明" })[key] ?? key;

  // ── 発行済みの流入URL ────────────────────────────────────────────────────
  // 生成済みの訪問は linkId = `lnk_<source>` を持つので、流入元ごとに 1 本発行済みという
  // 状態をそこから起こす（訪問だけあって発行元が無い、という矛盾を作らない）。
  // direct は流入URL経由ではないので一覧に出さない。
  const links: DemoLpLink[] = DEMO_LP_SOURCES.filter((s) => s.key !== "direct").map((s, i) => ({
    id: `lnk_${s.key}`,
    name: s.label,
    slug: s.key,
    url: `${DEMO_LP_URL}/?${DEMO_LP_PARAM}=${s.key}`,
    // poster(ポスターQR) だけ停止中にして「停止しても集計は残る」状態を見せる。
    active: s.key !== "poster",
    createdAt: new Date(Date.now() - (DEMO_LP_DAYS - i) * 24 * 60 * 60 * 1000).toISOString(),
  }));

  const linkStats = (linkId: string, from: string, to: string): DemoLpLinkStats => {
    const rows = visits.filter((v) => v.linkId === linkId && v.device !== "bot" && inRange(v, from, to));
    return {
      visits: rows.length,
      uniques: new Set(rows.map((v) => v.visitorId)).size,
      // visits は新しい順なので先頭が最終訪問。
      lastVisitAt: rows[0]?.occurredAt ?? null,
    };
  };

  const linkSummary = (l: DemoLpLink, from: string, to: string) => ({ ...l, stats: linkStats(l.id, from, to) });

  // 公開中の版（リモートフラグ）。features/lp/lpApi.tsx の LpPublishState と同じ形。
  const publish = {
    site: "hokuriku-it-conf.com",
    versionId: "v3.4",
    versions: ["v3.6", "v3.5", "v3.4", "v3.3", "v3.2", "v3.1", "v3.0", "v2.0"],
    updatedAt: null as string | null,
    updatedBy: null as string | null,
  };

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    if (pathname === "/api/v1/lp/publish") {
      if (method === "GET") return json({ ...publish, versions: [...publish.versions] });
      if (method === "POST") {
        const versionId = (body as { versionId?: unknown } | undefined)?.versionId;
        if (typeof versionId !== "string" || !publish.versions.includes(versionId)) {
          return problem("VALIDATION", "公開できない版です", 400);
        }
        publish.versionId = versionId;
        publish.updatedAt = new Date().toISOString();
        publish.updatedBy = "デモ 管理者";
        return json({ ...publish, versions: [...publish.versions] });
      }
    }

    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "";

    if (method === "GET" && pathname === "/api/v1/lp/links") {
      // 新しく発行したものを上に（画面の並びと一致させる）。
      const items = [...links]
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
        .map((l) => linkSummary(l, from, to));
      return json({ items });
    }

    if (method === "POST" && pathname === "/api/v1/lp/links") {
      const req = (body ?? {}) as { name?: string; slug?: string };
      const name = (req.name ?? "").trim();
      const slug = (req.slug ?? "").trim().toLowerCase();
      if (name.length === 0 || !/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
        return problem("VALIDATION", "名前とパラメータ値（半角英数字）を入力してください", 400);
      }
      if (links.some((l) => l.slug === slug)) {
        return problem("CONFLICT", `「${slug}」は既に発行済みです`, 409);
      }
      const created: DemoLpLink = {
        id: `lnk_${slug}`,
        name,
        slug,
        url: `${DEMO_LP_URL}/?${DEMO_LP_PARAM}=${slug}`,
        active: true,
        createdAt: new Date().toISOString(),
      };
      links.push(created);
      // 発行直後は実績 0。デモでも訪問を捏造しない（0 のまま出すのが正しい挙動）。
      return json(linkSummary(created, from, to), 201);
    }

    const patch = /^\/api\/v1\/lp\/links\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && patch) {
      const id = decodeURIComponent(patch[1]!);
      const link = links.find((l) => l.id === id);
      if (!link) return problem("NOT_FOUND", "その流入URLは見つかりません", 404);
      const req = (body ?? {}) as { active?: boolean };
      if (typeof req.active === "boolean") link.active = req.active;
      return json(linkSummary(link, from, to));
    }

    if (method !== "GET") return null;

    if (pathname === "/api/v1/lp/site-traffic") {
      const byDay: { date: string; pageViews: number; visits: number }[] = [];
      const start = new Date(`${from}T00:00:00`);
      const end = new Date(`${to}T00:00:00`);
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const k = demoLpDayKey(d);
        const [pageViews, visits] = DEMO_LP_SITE_DAYS[k] ?? [0, 0];
        byDay.push({ date: k, pageViews, visits });
      }
      // 流入元の実測は 9/28〜10/10 の合計しか持たないので、山の 10/01 を含む期間だけ出す。
      const byReferrer = from <= "2026-10-01" && "2026-10-01" <= to ? DEMO_LP_SITE_REFERRERS : [];
      // 流入元で絞った時: 日別の内訳を持たないので、その流入元の合計を全体の日別の形に按分する
      // （見た目/挙動の確認用。実 backend は日ごとの流入元データから集計する）。
      const referrer = url.searchParams.get("referrer");
      if (referrer) {
        const hit = byReferrer.find((r) => r.label === referrer);
        const allPv = byDay.reduce((n, d) => n + d.pageViews, 0);
        const allVisits = byDay.reduce((n, d) => n + d.visits, 0);
        for (const d of byDay) {
          d.pageViews = hit && allPv > 0 ? Math.round((d.pageViews / allPv) * hit.pageViews) : 0;
          d.visits = hit && allVisits > 0 ? Math.round((d.visits / allVisits) * hit.visits) : 0;
        }
      }
      const pageViews = byDay.reduce((n, d) => n + d.pageViews, 0);
      const visits = byDay.reduce((n, d) => n + d.visits, 0);
      return json({ configured: true, range: { from, to }, totals: { pageViews, visits }, byDay, byReferrer });
    }

    if (pathname === "/api/v1/lp/stats") {
      const includeBots = url.searchParams.get("includeBots") === "true";
      const source = url.searchParams.get("source");
      const inPeriod = visits.filter((v) => inRange(v, from, to));
      // 流入元の絞り込みは bySource 以外に効かせる（bySource は絞り込みの候補一覧でもある）。
      const windowed = source ? inPeriod.filter((v) => v.source === source) : inPeriod;
      const bots = windowed.filter((v) => v.device === "bot");
      const rows = includeBots ? windowed : windowed.filter((v) => v.device !== "bot");
      const sourceRows = includeBots ? inPeriod : inPeriod.filter((v) => v.device !== "bot");

      // 日別は「0 件の日」も行として出す（抜け落ちると折れ線/表が嘘をつく）。
      const byDayMap = new Map<string, number>();
      for (const v of rows) {
        const k = demoLpDayKey(new Date(v.occurredAt));
        byDayMap.set(k, (byDayMap.get(k) ?? 0) + 1);
      }
      const byDay: { date: string; visits: number }[] = [];
      const start = new Date(`${from}T00:00:00`);
      const end = new Date(`${to}T00:00:00`);
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const k = demoLpDayKey(d);
        byDay.push({ date: k, visits: byDayMap.get(k) ?? 0 });
      }

      return json({
        range: { from, to },
        totals: {
          visits: rows.length,
          uniques: new Set(rows.map((v) => v.visitorId)).size,
          botExcluded: includeBots ? 0 : bots.length,
        },
        bySource: bucket(sourceRows, (v) => v.source, sourceLabelOf),
        byDay,
        byDevice: bucket(rows, (v) => v.device, deviceLabelOf),
      });
    }

    if (pathname === "/api/v1/lp/visits") {
      const source = url.searchParams.get("source");
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 25)));
      const cursor = url.searchParams.get("cursor");

      const rows = visits
        .filter((v) => v.device !== "bot" && inRange(v, from, to))
        .filter((v) => (source ? v.source === source : true));
      // カーソル = 直前ページの最後の id。見つからない場合は先頭から（壊れたカーソルで空にしない）。
      const startIdx = cursor ? rows.findIndex((v) => v.id === cursor) + 1 : 0;
      const page = rows.slice(startIdx, startIdx + limit);
      const nextCursor = startIdx + limit < rows.length ? (page[page.length - 1]?.id ?? null) : null;
      return json({
        items: page.map(({ visitorId: _visitorId, ...v }) => v),
        nextCursor,
      });
    }

    return null;
  }

  return { handle, publish };
}

// ── LP管理 → チケット ──────────────────────────────────────────────────────────
// Answers the ticket wire contract (v2) in features/lp/lpApi.tsx:
//   GET   /api/v1/lp/tickets
//   POST  /api/v1/lp/tickets/enabled     { enabled }
//   POST  /api/v1/lp/tickets/cta         { enabled }      ctaEnabled (saved even while sales are off)
//   POST  /api/v1/lp/tickets/fields      { fields }      400 on invalid list
//   POST  /api/v1/lp/tickets/types       LpTicketTypeInput   201
//   PATCH /api/v1/lp/tickets/types/:id   Partial<LpTicketTypeInput>
//   GET   /api/v1/lp/tickets/orders      ?cursor&limit   newest first
//   POST  /api/v1/lp/tickets/orders/:id/approve        needs_review -> paid (409 otherwise)
//   POST  /api/v1/lp/tickets/orders/:id/refund         paid|needs_review -> refunded ({ result, order }; 0 円 = cancelled)
//   GET   /api/v1/lp/tickets/coupons     newest first; used = held tickets (paid / pending / needs_review)
//   POST  /api/v1/lp/tickets/coupons     { ticketTypeId, maxUses 1..1000, label? <=60, expiresAt? future }  201
//   PATCH /api/v1/lp/tickets/coupons/:id { active }   no delete (orders reference coupons)
//   (coupons need edit + lp:publish on the real backend; like the other publish routes the demo
//    session always holds lp:publish, so the store does not re-check it — the screen gates it.)
// Demo starts PUBLISHED but with paymentReady=false so the 「決済 未設定」 state is visible.
// Event = 2027-09-13(月) / 14(火): 一般・学生は Day 別の券種。sold/pending are TICKET counts.
// Orders are fixed (not random) so the stats a reviewer sees are the same every load.
type DemoTicketField = { id: string; label: string; description?: string; type: lpValues.LpFieldType; required: boolean; options: string[] };
type DemoTicketType = {
  id: string;
  name: string;
  description: string;
  priceJpy: number;
  capacity: number | null;
  dayLabel: string;
  maxPerOrder: number;
  active: boolean;
  openRegistration: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};
type DemoTicketOrderItem = { ticketTypeId: string; ticketTypeName: string; dayLabel: string; unitPriceJpy: number; quantity: number };
type DemoTicketOrder = {
  id: string;
  items: DemoTicketOrderItem[];
  quantity: number;
  amountJpy: number;
  status: DemoTicketOrderStatus;
  buyerName: string;
  buyerEmail: string;
  answers: { fieldId: string; label: string; value: string }[];
  createdAt: string;
  paidAt: string | null;
  reviewReason: string | null;
  couponId: string | null;
  paymentMethod: string | null;
  preview: boolean;
  test: boolean;
};
type DemoTicketCoupon = {
  id: string;
  code: string;
  label: string;
  ticketTypeId: string;
  maxUses: number;
  expiresAt: string | null;
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};
const DEMO_COUPON_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
type DemoTicketOrderStatus = "pending" | "paid" | "expired" | "refunded" | "needs_review";

function validDemoTicketType(input: Record<string, unknown>, partial: boolean): string | null {
  const has = (k: string): boolean => input[k] !== undefined;
  const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
  if (!partial || has("name")) {
    if (typeof input.name !== "string" || input.name.trim().length < 1 || input.name.trim().length > 60) return "name";
  }
  if (has("description") && (typeof input.description !== "string" || input.description.length > 300)) return "description";
  if (!partial || has("priceJpy")) {
    const p = input.priceJpy;
    if (!isInt(p) || p < 0 || p > 1_000_000 || (p > 0 && p < 50)) return "priceJpy";
  }
  if (has("capacity") && input.capacity !== null && (!isInt(input.capacity) || input.capacity < 1 || input.capacity > 100_000))
    return "capacity";
  if (has("dayLabel") && (typeof input.dayLabel !== "string" || input.dayLabel.trim().length > 30)) return "dayLabel";
  if (has("maxPerOrder") && (!isInt(input.maxPerOrder) || input.maxPerOrder < 1 || input.maxPerOrder > 20)) return "maxPerOrder";
  if (has("active") && typeof input.active !== "boolean") return "active";
  if (has("openRegistration") && typeof input.openRegistration !== "boolean") return "openRegistration";
  return null;
}

/** Custom form fields (tickets / proposals): same rules as lp-analytics parseFields. null = invalid. */
function validDemoFields(raw: unknown, reserved: readonly string[]): DemoTicketField[] | null {
  const ok =
    Array.isArray(raw) &&
    raw.length <= 20 &&
    new Set(raw.map((f: DemoTicketField) => f?.id)).size === raw.length &&
    raw.every(
      (f: DemoTicketField) =>
        typeof f?.id === "string" &&
        /^[a-z0-9_-]{1,40}$/.test(f.id) &&
        !reserved.includes(f.id) &&
        typeof f.label === "string" &&
        f.label.trim().length >= 1 &&
        f.label.length <= 60 &&
        lpValues.isLpFieldType(f.type) &&
        (f.description === undefined || (typeof f.description === "string" && f.description.length <= lpValues.LP_FIELD_DESCRIPTION_MAX)) &&
        typeof f.required === "boolean" &&
        Array.isArray(f.options) &&
        (!lpValues.isLpChoiceField(f.type) || (f.options.length >= 1 && f.options.length <= 20)),
    );
  if (!ok) return null;
  return (raw as DemoTicketField[]).map((f) => ({
    id: f.id,
    label: f.label.trim(),
    ...(f.description ? { description: f.description } : {}),
    type: f.type,
    required: f.required,
    options: lpValues.isLpChoiceField(f.type) ? [...f.options] : [],
  }));
}

function createLpTicketsStore() {
  const t0 = "2026-09-20T09:00:00.000Z";
  const settings = {
    site: "hokuriku-it-conf.com",
    // 販売は停止中（「プレビュー」タブでチケットありの見た目を確かめる demo）。
    enabled: false,
    ctaEnabled: false,
    paymentReady: false,
    paymentMethods: ["card", "paypay"] as ("card" | "paypay")[],
    // demo には Stripe も lp-analytics も無いので、プレビューのテスト購入は出せない。
    previewCheckout: false,
    // 機能 demo では VITE_LP_PUBLIC_URL で LP の demo Worker に向ける。
    publicUrl: `${((import.meta.env.VITE_LP_PUBLIC_URL as string | undefined) || DEMO_LP_URL).replace(/\/+$/, "")}/tickets`,
    fields: [
      { id: "f_affiliation", label: "所属", type: "text", required: false, options: [] },
      { id: "f_attendance", label: "参加区分", type: "select", required: true, options: ["現地", "オンライン"] },
    ] as DemoTicketField[],
    updatedAt: t0 as string | null,
    updatedBy: "デモ 管理者" as string | null,
  };
  const D1 = "Day 1 · 9/13(月)";
  const D2 = "Day 2 · 9/14(火)";
  const tt = (
    id: string,
    name: string,
    description: string,
    priceJpy: number,
    capacity: number | null,
    dayLabel: string,
    maxPerOrder: number,
    sortOrder: number,
    openRegistration = false,
  ): DemoTicketType => ({
    id,
    name,
    description,
    priceJpy,
    capacity,
    dayLabel,
    maxPerOrder,
    active: true,
    openRegistration,
    sortOrder,
    createdAt: t0,
    updatedAt: t0,
  });
  const types: DemoTicketType[] = [
    tt("tt_general_d1", "一般", "社会人・一般の方", 3000, 200, D1, 10, 0),
    tt("tt_student_d1", "学生", "学生証を当日ご提示ください", 1000, 100, D1, 10, 1),
    tt("tt_general_d2", "一般", "社会人・一般の方", 3000, 200, D2, 10, 2),
    tt("tt_student_d2", "学生", "学生証を当日ご提示ください", 1000, 100, D2, 10, 3),
    tt("tt_invite", "招待", "登壇者・スポンサー向け（両日）", 0, null, "", 5, 4),
    tt("tt_signup", "オンライン視聴", "配信の視聴（無料・クーポン不要）", 0, 500, "", 1, 5, true),
  ];
  const seedOrders: [string, [string, number][], string, DemoTicketOrderStatus, string, string, string][] = [
    // [id, [[typeId, 枚数]...], buyer, status, createdAt, 所属, 参加区分]
    ["ord_011", [["tt_invite", 1]], "松本 蓮", "paid", "2026-10-14T03:00:00.000Z", "登壇者", "現地"],
    ["ord_010", [["tt_general_d1", 1]], "小林 大輔", "needs_review", "2026-10-13T04:10:00.000Z", "", "現地"],
    ["ord_009", [["tt_student_d2", 1]], "加藤 さくら", "refunded", "2026-10-12T15:00:00.000Z", "金沢大学", "オンライン"],
    ["ord_008", [["tt_general_d1", 2], ["tt_general_d2", 2]], "山田 太郎", "pending", "2026-10-12T11:20:00.000Z", "北陸テック株式会社", "現地"],
    ["ord_007", [["tt_student_d1", 1], ["tt_student_d2", 1]], "佐藤 花子", "paid", "2026-10-11T08:05:00.000Z", "金沢工業大学", "現地"],
    ["ord_006", [["tt_general_d2", 1]], "鈴木 一郎", "paid", "2026-10-10T13:40:00.000Z", "", "オンライン"],
    ["ord_005", [["tt_invite", 3]], "高橋 美咲", "paid", "2026-10-09T02:15:00.000Z", "スポンサー A 社", "現地"],
    ["ord_004", [["tt_general_d1", 1]], "田中 健", "expired", "2026-10-07T10:00:00.000Z", "", "現地"],
    ["ord_003", [["tt_general_d1", 1], ["tt_student_d1", 3]], "伊藤 結衣", "paid", "2026-10-05T06:30:00.000Z", "富山大学", "オンライン"],
    ["ord_002", [["tt_general_d1", 5]], "渡辺 翔", "paid", "2026-10-03T12:10:00.000Z", "石川システム", "現地"],
    ["ord_001", [["tt_general_d1", 1], ["tt_general_d2", 1]], "中村 葵", "paid", "2026-10-01T09:45:00.000Z", "福井 IT 協会", "現地"],
  ];
  // クーポン: 使用中 / 上限到達 / 停止中 / 期限切れ を 1 件ずつ。used は注文から数える。
  const cp = (
    id: string,
    code: string,
    label: string,
    maxUses: number,
    active: boolean,
    expiresAt: string | null,
    createdAt: string,
  ): DemoTicketCoupon => ({ id, code, label, ticketTypeId: "tt_invite", maxUses, expiresAt, active, createdBy: "デモ 管理者", createdAt, updatedAt: createdAt });
  const coupons: DemoTicketCoupon[] = [
    cp("cpn_speakers", "SPKR7Q2M9X", "登壇者向け", 20, true, null, "2026-10-08T01:00:00.000Z"),
    cp("cpn_sponsor_a", "SPNSRA4K8H", "スポンサー A 社", 3, true, null, "2026-10-06T01:00:00.000Z"),
    cp("cpn_staff", "STAFF6WEB3", "運営スタッフ", 10, false, null, "2026-10-04T01:00:00.000Z"),
    cp("cpn_press", "PRESS5YTN2", "メディア招待", 5, true, "2026-10-10T14:59:59.000Z", "2026-10-02T01:00:00.000Z"),
  ];
  const couponOf: Record<string, string> = { ord_011: "cpn_speakers", ord_005: "cpn_sponsor_a" };
  // 当日受付の記録（demo はメモリだけ）。券は支払い済み/返金済みの注文から 1 席 1 枚で導く。
  let checkins: { ticketId: string; eventDay: string; checkedInAt: string; checkedInBy: string }[] = [];
  const demoTodayJst = (): string =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const demoTickets = () =>
    orders
      .filter((o) => o.status === "paid" || o.status === "refunded")
      .flatMap((o) =>
        o.items
          .flatMap((it) => Array.from({ length: it.quantity }, () => it))
          .map((it, n) => ({
            ticketId: `${o.id}-${n + 1}`,
            orderRef: o.id.slice(-8).toUpperCase(),
            ticketTypeName: it.ticketTypeName,
            dayLabel: it.dayLabel,
            buyerName: o.buyerName,
            valid: o.status === "paid",
          })),
      );
  const orders: DemoTicketOrder[] = seedOrders.map(([id, lines, buyerName, status, createdAt, aff, att], i) => {
    const couponId = couponOf[id] ?? null;
    const items = lines.map(([typeId, quantity]) => {
      const t = types.find((x) => x.id === typeId)!;
      // クーポン注文は常に 0 円。
      return { ticketTypeId: t.id, ticketTypeName: t.name, dayLabel: t.dayLabel, unitPriceJpy: couponId ? 0 : t.priceJpy, quantity };
    });
    return {
      id,
      items,
      quantity: items.reduce((n, it) => n + it.quantity, 0),
      amountJpy: items.reduce((n, it) => n + it.unitPriceJpy * it.quantity, 0),
      status,
      // 支払額が注文額と違った注文（人が Stripe で入金を確かめて確定する）。
      reviewReason: status === "needs_review" ? "amount_mismatch" : null,
      couponId,
      buyerName,
      buyerEmail: `buyer${seedOrders.length - i}@example.com`,
      answers: [
        { fieldId: "f_affiliation", label: "所属", value: aff },
        { fieldId: "f_attendance", label: "参加区分", value: att },
      ],
      createdAt,
      paidAt: status === "paid" || status === "refunded" ? createdAt : null,
      // 有料で支払い済みだけ手段あり（カードと PayPay を交互に）。無料・未確定は null。
      paymentMethod: status === "paid" && items.some((it) => it.unitPriceJpy > 0) ? (i % 2 === 0 ? "paypay" : "card") : null,
      // 最新の支払い済み 1 件は LP管理プレビューからのテスト購入（「テスト（プレビュー）」表示の見本）。
      preview: id === "ord_007",
      test: id === "ord_007",
    };
  });

  const summary = (t: DemoTicketType) => {
    let sold = 0;
    let pending = 0;
    let revenueJpy = 0;
    for (const o of orders) {
      for (const it of o.items) {
        if (it.ticketTypeId !== t.id) continue;
        if (o.status === "paid") {
          sold += it.quantity;
          revenueJpy += it.unitPriceJpy * it.quantity;
        } else if (o.status === "pending" || o.status === "needs_review") pending += it.quantity;
      }
    }
    return {
      ...t,
      stats: { sold, pending, revenueJpy, remaining: t.capacity === null ? null : Math.max(0, t.capacity - sold - pending) },
    };
  };
  const state = () => {
    const list = [...types].sort((a, b) => a.sortOrder - b.sortOrder).map(summary);
    return {
      ...settings,
      fields: settings.fields.map((f) => ({ ...f, options: [...f.options] })),
      types: list,
      totals: {
        sold: list.reduce((n, t) => n + t.stats.sold, 0),
        revenueJpy: list.reduce((n, t) => n + t.stats.revenueJpy, 0),
      },
    };
  };
  const touch = (): void => {
    settings.updatedAt = new Date().toISOString();
    settings.updatedBy = "デモ 管理者";
  };

  const couponView = (c: DemoTicketCoupon) => ({
    ...c,
    used: orders
      .filter((o) => o.couponId === c.id && (o.status === "paid" || o.status === "pending" || o.status === "needs_review"))
      .reduce((n, o) => n + o.quantity, 0),
  });
  const newCouponCode = (): string => {
    let code = "";
    do {
      code = Array.from({ length: 10 }, () => DEMO_COUPON_ALPHABET[Math.floor(Math.random() * DEMO_COUPON_ALPHABET.length)]).join("");
    } while (coupons.some((c) => c.code === code));
    return code;
  };

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    if (!pathname.startsWith("/api/v1/lp/tickets")) return null;
    const req = (body ?? {}) as Record<string, unknown>;

    if (method === "GET" && pathname === "/api/v1/lp/tickets") return json(state());

    if (method === "POST" && pathname === "/api/v1/lp/tickets/enabled") {
      if (typeof req.enabled !== "boolean") return problem("VALIDATION_FAILED", "enabled を指定してください", 400);
      settings.enabled = req.enabled;
      touch();
      return json(state());
    }

    if (method === "POST" && pathname === "/api/v1/lp/tickets/cta") {
      if (typeof req.enabled !== "boolean") return problem("VALIDATION_FAILED", "enabled を指定してください", 400);
      settings.ctaEnabled = req.enabled;
      touch();
      return json(state());
    }

    if (method === "POST" && pathname === "/api/v1/lp/tickets/fields") {
      const fields = validDemoFields(req.fields, ["name", "email"]);
      if (!fields) return problem("VALIDATION_FAILED", "入力項目の形式が正しくありません", 400);
      settings.fields = fields;
      touch();
      return json(state());
    }

    if (method === "POST" && pathname === "/api/v1/lp/tickets/types") {
      const bad = validDemoTicketType(req, false);
      if (bad) return problem("VALIDATION_FAILED", `券種の入力が正しくありません（${bad}）`, 400);
      if (req.openRegistration === true && req.priceJpy !== 0)
        return problem("VALIDATION_FAILED", "無料参加登録は 0 円の券種だけに設定できます", 400);
      const now = new Date().toISOString();
      const created: DemoTicketType = {
        id: `tt_${Math.random().toString(36).slice(2, 10)}`,
        name: String(req.name).trim(),
        description: typeof req.description === "string" ? req.description.trim() : "",
        priceJpy: req.priceJpy as number,
        capacity: (req.capacity as number | null | undefined) ?? null,
        dayLabel: typeof req.dayLabel === "string" ? req.dayLabel.trim() : "",
        maxPerOrder: typeof req.maxPerOrder === "number" ? req.maxPerOrder : 10,
        active: typeof req.active === "boolean" ? req.active : true,
        openRegistration: req.openRegistration === true,
        sortOrder: types.length,
        createdAt: now,
        updatedAt: now,
      };
      types.push(created);
      return json(summary(created), 201);
    }

    const typeMatch = /^\/api\/v1\/lp\/tickets\/types\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && typeMatch) {
      const t = types.find((x) => x.id === decodeURIComponent(typeMatch[1]!));
      if (!t) return problem("NOT_FOUND", "その券種は見つかりません", 404);
      const bad = validDemoTicketType(req, true);
      if (bad) return problem("VALIDATION_FAILED", `券種の入力が正しくありません（${bad}）`, 400);
      const nextPrice = typeof req.priceJpy === "number" ? req.priceJpy : t.priceJpy;
      const nextOpen = typeof req.openRegistration === "boolean" ? req.openRegistration : t.openRegistration;
      if (nextOpen && nextPrice !== 0) return problem("VALIDATION_FAILED", "無料参加登録は 0 円の券種だけに設定できます", 400);
      if (typeof req.name === "string") t.name = req.name.trim();
      if (typeof req.description === "string") t.description = req.description.trim();
      if (typeof req.priceJpy === "number") t.priceJpy = req.priceJpy;
      if (req.capacity !== undefined) t.capacity = req.capacity as number | null;
      if (typeof req.dayLabel === "string") t.dayLabel = req.dayLabel.trim();
      if (typeof req.maxPerOrder === "number") t.maxPerOrder = req.maxPerOrder;
      if (typeof req.active === "boolean") t.active = req.active;
      if (typeof req.openRegistration === "boolean") t.openRegistration = req.openRegistration;
      t.updatedAt = new Date().toISOString();
      return json(summary(t));
    }

    if (method === "POST" && pathname === "/api/v1/lp/tickets/preview-token") {
      return problem("LP_TICKET_PREVIEW_UNAVAILABLE", "Stripe がテストモードではないため、プレビューから購入テストはできません", 409);
    }

    if (method === "GET" && pathname === "/api/v1/lp/tickets/orders/export") {
      const head = "注文番号,氏名,メールアドレス,枚数,金額\n";
      const lines = orders.map((o) => [o.id, o.buyerName, o.buyerEmail, o.quantity, o.amountJpy].join(",")).join("\n");
      return new Response(`\ufeff${head}${lines}\n`, { status: 200, headers: { "content-type": "text/csv; charset=utf-8" } });
    }

    if (method === "GET" && pathname === "/api/v1/lp/tickets/orders") {
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 25)));
      const cursor = url.searchParams.get("cursor");
      const sorted = [...orders].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
      const startIdx = cursor ? sorted.findIndex((o) => o.id === cursor) + 1 : 0;
      const items = sorted.slice(startIdx, startIdx + limit);
      const nextCursor = startIdx + limit < sorted.length ? (items[items.length - 1]?.id ?? null) : null;
      return json({ items, nextCursor });
    }

    if (method === "GET" && pathname === "/api/v1/lp/tickets/coupons") {
      const items = [...coupons].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)).map(couponView);
      return json({ items });
    }

    if (method === "POST" && pathname === "/api/v1/lp/tickets/coupons") {
      const now = new Date().toISOString();
      const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
      const typeId = typeof req.ticketTypeId === "string" ? req.ticketTypeId.trim() : "";
      if (!typeId) return problem("VALIDATION_FAILED", "対象の券種を指定してください", 400);
      if (!types.some((t) => t.id === typeId)) return problem("VALIDATION_FAILED", "その券種は見つかりません", 400);
      if (!isInt(req.maxUses) || req.maxUses < 1 || req.maxUses > 1000) return problem("VALIDATION_FAILED", "使える枚数は 1〜1000 です", 400);
      const label = req.label === undefined || req.label === null ? "" : req.label;
      if (typeof label !== "string" || label.trim().length > 60) return problem("VALIDATION_FAILED", "用途メモは 60 文字以内です", 400);
      let expiresAt: string | null = null;
      if (req.expiresAt !== undefined && req.expiresAt !== null && req.expiresAt !== "") {
        const ms = typeof req.expiresAt === "string" ? Date.parse(req.expiresAt) : NaN;
        if (!Number.isFinite(ms) || ms <= Date.parse(now)) return problem("VALIDATION_FAILED", "期限は未来の日時にしてください", 400);
        expiresAt = new Date(ms).toISOString();
      }
      const created: DemoTicketCoupon = {
        id: `cpn_${Math.random().toString(36).slice(2, 10)}`,
        code: newCouponCode(),
        label: label.trim(),
        ticketTypeId: typeId,
        maxUses: req.maxUses,
        expiresAt,
        active: true,
        createdBy: "デモ 管理者",
        createdAt: now,
        updatedAt: now,
      };
      coupons.push(created);
      return json(couponView(created), 201);
    }

    const couponMatch = method === "PATCH" ? /^\/api\/v1\/lp\/tickets\/coupons\/([^/]+)$/.exec(pathname) : null;
    if (couponMatch) {
      const c = coupons.find((x) => x.id === decodeURIComponent(couponMatch[1]!));
      if (!c) return problem("NOT_FOUND", "そのクーポンは見つかりません", 404);
      if (typeof req.active !== "boolean") return problem("VALIDATION_FAILED", "active を指定してください", 400);
      c.active = req.active;
      c.updatedAt = new Date().toISOString();
      return json(couponView(c));
    }

    const approveMatch = method === "POST" ? /^\/api\/v1\/lp\/tickets\/orders\/([^/]+)\/approve$/.exec(pathname) : null;
    if (approveMatch) {
      const o = orders.find((x) => x.id === decodeURIComponent(approveMatch[1]!));
      if (!o) return json({ error: { code: "NOT_FOUND", message: "order not found" } }, 404);
      if (o.status !== "needs_review") return json({ error: { code: "CONFLICT", message: "この注文は要確認ではありません" } }, 409);
      o.status = "paid";
      o.paidAt = o.paidAt ?? new Date().toISOString();
      return json(o);
    }

    // デモは Stripe を持たないので、有料も即「返金済み」（本番は Stripe の返金完了で反映）。
    const refundMatch = method === "POST" ? /^\/api\/v1\/lp\/tickets\/orders\/([^/]+)\/refund$/.exec(pathname) : null;
    if (refundMatch) {
      const o = orders.find((x) => x.id === decodeURIComponent(refundMatch[1]!));
      if (!o) return json({ error: { code: "NOT_FOUND", message: "order not found" } }, 404);
      if (o.status !== "paid" && o.status !== "needs_review") {
        return json({ error: { code: "LP_TICKET_REFUND_REFUSED", message: "この注文は返金・取消できません", details: { reason: "not_refundable" } } }, 409);
      }
      if (!lpTickets.isLpTicketRefundOpen(new Date().toISOString())) {
        return json({ error: { code: "LP_TICKET_REFUND_REFUSED", message: "返金・取消の受付は開催最終日で終了しました", details: { reason: "refund_window_closed" } } }, 409);
      }
      o.status = "refunded";
      return json({ result: o.amountJpy === 0 ? "cancelled" : "refunded", order: o });
    }

    // 当日受付（lp:checkin）。実サーバー（services/lp-tickets/src/checkin.ts）と同じ判定を簡略に。
    //   券 ID = `<注文 ID>-<枚目>`（demo の手入力はこれ。例 ord_002-1）。QR の URL（…/t/<id>.<sig>）も読む。
    if (method === "POST" && pathname === "/api/v1/lp/tickets/checkin") {
      const day = typeof req.eventDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.eventDay) ? req.eventDay : demoTodayJst();
      let code = typeof req.code === "string" ? req.code.normalize("NFKC").trim() : "";
      const at = code.lastIndexOf("/t/");
      if (at >= 0) code = code.slice(at + 3).split(/[/?#]/)[0] ?? "";
      code = code.split(".")[0] ?? "";
      const none = { checkedInAt: null, checkedInBy: null, dayCheck: null };
      const t = demoTickets().find((x) => x.ticketId.toLowerCase() === code.toLowerCase());
      if (!t) return json({ result: "unknown", eventDay: day, ticket: null, ...none });
      const ticket = { ticketId: t.ticketId, orderRef: t.orderRef, ticketTypeName: t.ticketTypeName, dayLabel: t.dayLabel, holderName: null, buyerName: t.buyerName };
      if (!t.valid) return json({ result: "void", eventDay: day, ticket, ...none });
      const md = `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
      const dated = /\d{1,2}\/\d{1,2}/.exec(t.dayLabel)?.[0];
      const dayCheck = !t.dayLabel ? "all_days" : !dated ? "unverified" : dated === md ? "match" : null;
      if (!dayCheck) return json({ result: "wrong_day", eventDay: day, ticket, ...none });
      // 券ごとに初回だけ: どの日でも行があれば already（初回の日時を返す）。
      const prior = checkins.filter((c) => c.ticketId === t.ticketId).sort((a, b) => (a.checkedInAt < b.checkedInAt ? -1 : 1))[0];
      if (prior) return json({ result: "already", eventDay: day, ticket, checkedInAt: prior.checkedInAt, checkedInBy: prior.checkedInBy, dayCheck });
      const now = new Date().toISOString();
      checkins.push({ ticketId: t.ticketId, eventDay: day, checkedInAt: now, checkedInBy: "usr_demo_admin" });
      return json({ result: "ok", eventDay: day, ticket, checkedInAt: now, checkedInBy: "usr_demo_admin", dayCheck });
    }

    const undoMatch = method === "DELETE" ? /^\/api\/v1\/lp\/tickets\/checkin\/([^/]+)$/.exec(pathname) : null;
    if (undoMatch) {
      const ticketId = decodeURIComponent(undoMatch[1]!);
      const day = url.searchParams.get("day") || demoTodayJst();
      const before = checkins.length;
      const first = checkins.find((c) => c.ticketId === ticketId);
      checkins = checkins.filter((c) => c.ticketId !== ticketId); // 日を問わず全部消す
      return json({ ticketId, eventDay: first?.eventDay ?? day, removed: checkins.length < before });
    }

    if (method === "GET" && pathname === "/api/v1/lp/tickets/checkins") {
      const day = url.searchParams.get("day") || demoTodayJst();
      const byId = new Map(demoTickets().map((t) => [t.ticketId, t]));
      const items = checkins
        .filter((c) => c.eventDay === day)
        .sort((a, b) => (a.checkedInAt < b.checkedInAt ? 1 : -1))
        .map((c) => {
          const t = byId.get(c.ticketId)!;
          return { ...c, orderRef: t.orderRef, ticketTypeName: t.ticketTypeName, dayLabel: t.dayLabel, holderName: null, buyerName: t.buyerName };
        });
      const counts = new Map<string, number>();
      for (const c of checkins) counts.set(c.eventDay, (counts.get(c.eventDay) ?? 0) + 1);
      const days = [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([eventDay, count]) => ({ eventDay, count }));
      return json({ eventDay: day, count: items.length, days, items, nextCursor: null });
    }

    return null;
  }

  return { handle, settings };
}

// Answers the 公開設定 wire contract (lp-analytics site-config.ts; types in @dub/types lp):
//   GET  /api/v1/lp/site-config
//   PUT  /api/v1/lp/site-config/draft         { config, revision }   409 on stale revision, 400 on invalid
//   POST /api/v1/lp/site-config/draft/reset   { revision? }
//   POST /api/v1/lp/site-config/publish       { config, revision }   writes the release into the
//                                             publish / tickets / proposals stores (their state is the 正本)
type DemoRelease = { versionId: string; ticketsEnabled: boolean; ticketsCtaEnabled: boolean; proposalsEnabled: boolean };
function createLpSiteConfigStore(deps: {
  publish: { versionId: string; updatedAt: string | null; updatedBy: string | null };
  tickets: { enabled: boolean; ctaEnabled: boolean; updatedAt: string | null };
  proposals: { enabled: boolean; updatedAt: string | null };
}) {
  let publishedLayout = lpValues.defaultLayout();
  let draftJson: unknown = null;
  let revision = 0;
  let draftUpdatedAt: string | null = null;
  let publishedAt: string | null = null;
  const by = "デモ 管理者";

  const release = (): DemoRelease => ({
    versionId: deps.publish.versionId,
    ticketsEnabled: deps.tickets.enabled,
    ticketsCtaEnabled: deps.tickets.ctaEnabled,
    proposalsEnabled: deps.proposals.enabled,
  });
  const state = () => {
    const published = { layout: structuredClone(publishedLayout), release: release() };
    const draft = draftJson ? structuredClone(draftJson) : structuredClone(published);
    return {
      site: lpValues.LP_PUBLISH_SITE,
      draft,
      published,
      revision,
      draftUpdatedAt,
      draftUpdatedBy: draftUpdatedAt ? by : null,
      publishedAt,
      publishedBy: publishedAt ? by : null,
    };
  };
  const parseWrite = (body: unknown) => {
    const b = (body ?? {}) as { config?: unknown; revision?: unknown };
    const { config, issues } = lpValues.validateSiteConfig(b.config);
    if (!config || issues.length > 0 || typeof b.revision !== "number") {
      return { error: problem("VALIDATION_FAILED", "公開設定の形式が正しくありません", 400, issues) };
    }
    if (b.revision !== revision) {
      return { error: problem("CONFLICT", "公開設定が他の操作で更新されています。最新の内容を読み込んでからやり直してください", 409) };
    }
    return { config };
  };

  function handle(method: string, pathname: string, _url: URL, body: unknown): Response | null {
    if (!pathname.startsWith("/api/v1/lp/site-config")) return null;
    const now = new Date().toISOString();
    if (method === "GET" && pathname === "/api/v1/lp/site-config") return json(state());
    if (method === "PUT" && pathname === "/api/v1/lp/site-config/draft") {
      const r = parseWrite(body);
      if (r.error) return r.error;
      draftJson = r.config;
      revision += 1;
      draftUpdatedAt = now;
      return json(state());
    }
    if (method === "POST" && pathname === "/api/v1/lp/site-config/draft/reset") {
      const rev = (body as { revision?: unknown } | undefined)?.revision;
      if (typeof rev === "number" && rev !== revision) return problem("CONFLICT", "公開設定が他の操作で更新されています", 409);
      draftJson = null;
      revision += 1;
      draftUpdatedAt = now;
      return json(state());
    }
    if (method === "POST" && pathname === "/api/v1/lp/site-config/publish") {
      const r = parseWrite(body);
      if (r.error) return r.error;
      const rel = r.config!.release;
      publishedLayout = r.config!.layout;
      if (deps.publish.versionId !== rel.versionId) Object.assign(deps.publish, { versionId: rel.versionId, updatedAt: now, updatedBy: by });
      Object.assign(deps.tickets, { enabled: rel.ticketsEnabled, ctaEnabled: rel.ticketsCtaEnabled, updatedAt: now });
      Object.assign(deps.proposals, { enabled: rel.proposalsEnabled, updatedAt: now });
      // 下書きを保存したことが無ければ本番に追従する（実 API と同じ）。
      revision += 1;
      publishedAt = now;
      return json(state());
    }
    return null;
  }

  return { handle };
}

// Answers the proposals wire contract in features/lp/lpApi.tsx:
//   GET   /api/v1/lp/proposals
//   POST  /api/v1/lp/proposals/enabled           { enabled }
//   POST  /api/v1/lp/proposals/fields            { fields }   400 on invalid list / fixed ids
//   GET   /api/v1/lp/proposals/submissions       ?cursor&limit   newest first
//   PATCH /api/v1/lp/proposals/submissions/:id   { status }
type DemoProposalStatus = "submitted" | "accepted" | "rejected";
type DemoProposal = {
  id: string;
  speakerName: string;
  email: string;
  title: string;
  abstract: string;
  answers: { fieldId: string; label: string; value: string }[];
  status: DemoProposalStatus;
  reviewedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

function createLpProposalsStore() {
  const settings = {
    site: "hokuriku-it-conf.com",
    enabled: false,
    publicUrl: `${((import.meta.env.VITE_LP_PUBLIC_URL as string | undefined) || DEMO_LP_URL).replace(/\/+$/, "")}/proposals`,
    fields: [
      { id: "format", label: "発表形式", type: "radio", required: true, options: ["セッション（30分）", "LT（5分）"] },
      { id: "topics", label: "テーマ", description: "当てはまるものをすべて選んでください", type: "multiselect", required: false, options: ["Web", "モバイル", "インフラ", "AI"] },
      { id: "affiliation", label: "所属", type: "text", required: false, options: [] },
      { id: "bio", label: "自己紹介", type: "textarea", required: false, options: [] },
      { id: "unavailable", label: "登壇できない日", type: "date", required: false, options: [] },
    ] as DemoTicketField[],
    updatedAt: null as string | null,
    updatedBy: null as string | null,
  };
  const seed: [string, string, string, string, string, string, DemoProposalStatus, string][] = [
    ["金沢 花子", "hanako@example.com", "北陸の中小企業で始める生成 AI 活用", "社内の問い合わせ対応を LLM で半自動化した 1 年間の記録。失敗した設計と、続いている運用の工夫を話します。", "セッション（30分）", "株式会社カナザワソフト", "submitted", "2026-10-13T09:12:00Z"],
    ["富山 次郎", "jiro@example.com", "Cloudflare Workers だけで作るイベントサイト", "無料枠に収めるための D1 / KV の使い分けと、1 Worker に全版を同梱して公開版をフラグで切り替える方法。", "LT（5分）", "", "accepted", "2026-10-12T14:40:00Z"],
    ["福井 三郎", "saburo@example.com", "学生エンジニアがハッカソンで勝つためのチーム設計", "ハッカソンで 3 回入賞したチームの役割分担と、48 時間の時間配分の実例。", "セッション（30分）", "金沢工業大学", "submitted", "2026-10-11T03:05:00Z"],
    ["石川 四郎", "shiro@example.com", "レガシー PHP を止めずに TypeScript へ移す", "毎日売上が立つ EC サイトを、止めずに段階移行した手順と計測。", "セッション（30分）", "北陸 EC 株式会社", "rejected", "2026-10-10T08:20:00Z"],
    ["能登 五月", "satsuki@example.com", "地方からリモートで OSS にコントリビュートする", "初めての PR からメンテナになるまでにやったこと。", "LT（5分）", "フリーランス", "submitted", "2026-10-09T12:00:00Z"],
  ];
  const proposals: DemoProposal[] = seed.map(([speakerName, email, title, abstract, format, aff, status, createdAt], i) => ({
    id: `lpp_demo_${i + 1}`,
    speakerName,
    email,
    title,
    abstract,
    answers: [
      { fieldId: "format", label: "発表形式", value: format },
      { fieldId: "affiliation", label: "所属", value: aff },
      { fieldId: "bio", label: "自己紹介", value: "" },
    ],
    status,
    reviewedBy: status === "submitted" ? null : "デモ 管理者",
    createdAt,
    updatedAt: createdAt,
  }));
  const state = () => ({
    ...settings,
    fields: settings.fields.map((f) => ({ ...f, options: [...f.options] })),
    totals: {
      total: proposals.length,
      accepted: proposals.filter((p) => p.status === "accepted").length,
      rejected: proposals.filter((p) => p.status === "rejected").length,
    },
  });
  const touch = (): void => {
    settings.updatedAt = new Date().toISOString();
    settings.updatedBy = "デモ 管理者";
  };

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    if (!pathname.startsWith("/api/v1/lp/proposals")) return null;
    const req = (body ?? {}) as Record<string, unknown>;

    if (method === "GET" && pathname === "/api/v1/lp/proposals") return json(state());

    if (method === "POST" && pathname === "/api/v1/lp/proposals/enabled") {
      if (typeof req.enabled !== "boolean") return problem("VALIDATION_FAILED", "enabled を指定してください", 400);
      settings.enabled = req.enabled;
      touch();
      return json(state());
    }

    if (method === "POST" && pathname === "/api/v1/lp/proposals/fields") {
      const fields = validDemoFields(req.fields, ["name", "email", "title", "abstract"]);
      if (!fields) return problem("VALIDATION_FAILED", "入力項目の形式が正しくありません", 400);
      settings.fields = fields;
      touch();
      return json(state());
    }

    if (method === "GET" && pathname === "/api/v1/lp/proposals/submissions") {
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 25)));
      const cursor = url.searchParams.get("cursor");
      const sorted = [...proposals].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
      const startIdx = cursor ? sorted.findIndex((p) => p.id === cursor) + 1 : 0;
      const items = sorted.slice(startIdx, startIdx + limit);
      const nextCursor = startIdx + limit < sorted.length ? (items[items.length - 1]?.id ?? null) : null;
      return json({ items, nextCursor });
    }

    const m = /^\/api\/v1\/lp\/proposals\/submissions\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && m) {
      const p = proposals.find((x) => x.id === decodeURIComponent(m[1]!));
      if (!p) return problem("NOT_FOUND", "その応募は見つかりません", 404);
      if (req.status !== "submitted" && req.status !== "accepted" && req.status !== "rejected") {
        return problem("VALIDATION_FAILED", "選考状況が正しくありません", 400);
      }
      p.status = req.status;
      p.reviewedBy = "デモ 管理者";
      p.updatedAt = new Date().toISOString();
      return json(p);
    }

    return null;
  }

  return { handle, settings };
}

// ── 会計 (member-service /members/accounting/issuer の demo) ─────────────────────
// 発行者情報 1 件をメモリで持つ。検査・正規化は本物と同じ @dub/types accounting を使う。
function createAccountingStore(me: () => { id: string; displayName: string }) {
  let issuer: accountingValues.AccountingIssuer | null = null;
  // プライバシーポリシーは版ごとに積む（本物と同じく最新 = 末尾）。
  const policies: accountingValues.PrivacyPolicy[] = [];
  function handlePolicy(method: string, body: any): Response | null {
    const latest = policies[policies.length - 1] ?? null;
    if (method === "GET") {
      const history = policies.slice().reverse().slice(0, accountingValues.PRIVACY_POLICY_HISTORY_LIMIT)
        .map(({ version, updatedByName, updatedAt }) => ({ version, updatedByName, updatedAt }));
      return json({ policy: latest, history } satisfies accountingValues.GetPrivacyPolicyResponse);
    }
    if (method !== "PUT") return null;
    if ((latest?.version ?? 0) !== body?.expectedVersion) return json({ error: { code: "ACCOUNTING_PRIVACY_POLICY_VERSION_CONFLICT", message: "conflict" } }, 409);
    const parsed = privacyPolicyValues.parsePrivacyPolicyBody(body?.body);
    if (!parsed.ok) return json({ error: { code: "VALIDATION_FAILED", message: "Validation failed", details: [{ field: "body", reason: parsed.reason }] } }, 400);
    const u = me();
    const saved: accountingValues.PrivacyPolicy = { body: parsed.value, version: body.expectedVersion + 1, updatedBy: u.id as accountingValues.PrivacyPolicy["updatedBy"], updatedByName: u.displayName, updatedAt: new Date().toISOString() };
    policies.push(saved);
    return json(saved satisfies accountingValues.PutPrivacyPolicyResponse);
  }
  function handle(method: string, pathname: string, body: any): Response | null {
    if (pathname === "/api/v1/members/accounting/privacy-policy") return handlePolicy(method, body);
    if (pathname !== "/api/v1/members/accounting/issuer") return null;
    if (method === "GET") return json({ issuer } satisfies accountingValues.GetIssuerResponse);
    if (method !== "PUT") return null;
    if ((issuer?.version ?? 0) !== body?.expectedVersion) return json({ error: { code: "ACCOUNTING_VERSION_CONFLICT", message: "conflict" } }, 409);
    const parsed = accountingValues.parseIssuerInput(body);
    if (!parsed.ok) return json({ error: { code: "VALIDATION_FAILED", message: "Validation failed", details: parsed.errors } }, 400);
    const u = me();
    issuer = { ...parsed.value, version: body.expectedVersion + 1, updatedBy: u.id as accountingValues.AccountingIssuer["updatedBy"], updatedByName: u.displayName, updatedAt: new Date().toISOString() };
    return json({ ...issuer, warnings: parsed.warnings } satisfies accountingValues.PutIssuerResponse);
  }
  return { handle };
}

// ── 目標管理 (member-service /members/goals の demo) ─────────────────────────────
// 保存はメモリ上。実績は本物と同じ指標の見本値を月ごとに持ち、計算は @dub/types goal を使う。
function createGoalsStore(
  me: () => { id: string; displayName: string },
  teams: () => goalValues.GoalTeam[],
  sponsorActuals: (month: string) => Partial<Record<goalValues.GoalMetric, number>>,
) {
  type Row = Omit<goalValues.TeamGoal, "kpis" | "percent"> & { kpis: goalValues.Kpi[] };
  const month = goalValues.currentMonth();
  const prev = goalValues.shiftMonth(month, -1);
  const kpi = (name: string, metric: goalValues.GoalMetric, target: number, manualActual = 0): goalValues.Kpi => ({ name, metric, target, manualActual });
  const row = (teamId: string, m: string, title: string, kpis: goalValues.Kpi[]): Row => ({
    teamId, month: m, title, kpis, version: 1, updatedBy: "usr_lead" as Row["updatedBy"], updatedByName: "統括 山本", updatedAt: `${m}-01T00:00:00.000Z`,
  });
  const rows: Row[] = [
    row("team_dev", month, "参加者向け機能を期日どおりに出す", [kpi("期日までに終えるタスク", "tasks_done", 18), kpi("タスク完了率", "tasks_done_rate", 90)]),
    row("team_sponsor", month, "協賛の打診を増やす", [kpi("新規接触数", "sponsor_contacted", 15), kpi("提案数", "sponsor_proposed", 4), kpi("内諾・契約数", "sponsor_agreed", 2), kpi("協賛額", "sponsor_amount", 1_000_000), kpi("お礼状の送付", "manual", 10, 4)]),
    row("team_pr", month, "LP の認知を広げる", [kpi("LP の訪問者数", "lp_visitors", 1000), kpi("SNS 投稿数", "manual", 12, 13)]),
    row("team_hq", month, "運営メンバーを増やす", [kpi("応募者数", "hr_applicants", 8), kpi("採用数", "hr_hired", 3)]),
    row("team_dev", prev, "参加者向け機能の土台を作る", [kpi("期日までに終えるタスク", "tasks_done", 12)]),
    row("team_sponsor", prev, "協賛の打診を始める", [kpi("新規接触数", "sponsor_contacted", 2), kpi("提案数", "sponsor_proposed", 1), kpi("内諾・契約数", "sponsor_agreed", 1)]),
  ];
  const actuals = (teamId: string, m: string): Partial<Record<goalValues.GoalMetric, number | null>> => {
    const scale = m === month ? 1 : m === prev ? 1.3 : 0;
    const team: Record<string, [number, number]> = { team_dev: [11, 15], team_sponsor: [2, 3], team_pr: [1, 4], team_hq: [3, 4] };
    const [done, total] = team[teamId] ?? [0, 0];
    return {
      tasks_done: Math.round(done * scale),
      tasks_done_rate: total === 0 || scale === 0 ? null : Math.round((Math.round(done * scale) / total) * 100),
      hr_applicants: Math.round(5 * scale), hr_interviews: Math.round(4 * scale), hr_hired: Math.round(scale),
      sponsor_cards: Math.round(13 * scale), participations: Math.round(6 * scale), lp_visitors: Math.round(640 * scale),
      ...sponsorActuals(m),
    };
  };
  const toGoal = ({ kpis, ...r }: Row): goalValues.TeamGoal => {
    const a = actuals(r.teamId, r.month);
    const progress = kpis.map((k): goalValues.KpiProgress => {
      const actual = k.metric === "manual" ? k.manualActual : (a[k.metric] ?? null);
      return { ...k, status: actual === null ? "empty" : "ok", actual, percent: goalValues.kpiPercent(actual, k.target) };
    });
    return { ...r, kpis: progress, percent: goalValues.goalPercent(progress) };
  };
  function handle(method: string, pathname: string, url: URL, body: any): Response | null {
    if (pathname === "/api/v1/members/goals" && method === "GET") {
      const m = url.searchParams.get("month") ?? month;
      const res: goalValues.ListGoalsResponse = { month: m, teams: teams(), goals: rows.filter((r) => r.month === m).map(toGoal) };
      return json(res);
    }
    if (pathname === "/api/v1/members/sponsor/goals" && method === "GET") {
      const to = url.searchParams.get("to") ?? month;
      const from = url.searchParams.get("from") ?? goalValues.shiftMonth(to, -5);
      const res: goalValues.SponsorTabResponse = {
        months: goalValues.monthsBetween(from, to).map((m) => {
          const a = actuals("", m);
          const counts = Object.fromEntries(goalValues.SPONSOR_TAB_METRICS.map((k) => [k, a[k] ?? 0]));
          return goalValues.sponsorTabMonthOf(m, rows.filter((r) => r.month === m).flatMap((r) => r.kpis), counts);
        }),
      };
      return json(res);
    }
    const hit = /^\/api\/v1\/members\/goals\/([^/]+)\/(\d{4}-\d{2})$/.exec(pathname);
    if (!hit) return null;
    const [, teamId, m] = hit as unknown as [string, string, string];
    const i = rows.findIndex((r) => r.teamId === teamId && r.month === m);
    if (method === "DELETE") {
      if (i < 0) return json({ error: { code: "GOAL_NOT_FOUND", message: "Goal not found" } }, 404);
      rows.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    if (method !== "PUT") return null;
    if ((rows[i]?.version ?? 0) !== body.expectedVersion) return json({ error: { code: "GOAL_VERSION_CONFLICT", message: "conflict" } }, 409);
    const u = me();
    const next: Row = { teamId, month: m, title: body.title, kpis: body.kpis, version: body.expectedVersion + 1, updatedBy: u.id as Row["updatedBy"], updatedByName: u.displayName, updatedAt: new Date().toISOString() };
    if (i < 0) rows.push(next); else rows[i] = next;
    return json(toGoal(next));
  }
  return { handle };
}

// ── スポンサー (member-service /members/sponsor/* の demo) ──────────────────────
// 名刺の CRUD + 写真 (生バイト)。seed の写真は SVG で描いた名刺風の画像。撮影/選択した写真は
// メモリにそのまま持ち、一覧・詳細に出る (リロードで消える)。
type DemoCardImage = { bytes: ArrayBuffer; type: string };

function demoCardSvg(company: string, person: string, title: string, accent: string): string {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="910" height="550" viewBox="0 0 910 550">` +
    `<rect width="910" height="550" fill="#fbfaf7"/><rect width="910" height="18" fill="${accent}"/>` +
    `<text x="60" y="120" font-family="sans-serif" font-size="34" fill="#333">${esc(company)}</text>` +
    `<text x="60" y="210" font-family="sans-serif" font-size="26" fill="#666">${esc(title)}</text>` +
    `<text x="60" y="290" font-family="sans-serif" font-size="60" font-weight="bold" fill="#111">${esc(person)}</text>` +
    `<line x1="60" y1="360" x2="850" y2="360" stroke="#ddd" stroke-width="2"/>` +
    `<text x="60" y="430" font-family="sans-serif" font-size="22" fill="#777">TEL 076-000-0000  /  info@example.co.jp</text>` +
    `<circle cx="790" cy="150" r="56" fill="${accent}" opacity="0.85"/></svg>`;
}

function createSponsorStore(me: () => { id: string; displayName: string }) {
  // 常に過去 (今日の分も 30 分前) にして、新しく登録した名刺が先頭に来るようにする。
  const at = (daysAgo: number): string => new Date(Date.now() - daysAgo * 86_400_000 - 30 * 60_000).toISOString();
  const enc = new TextEncoder();
  const images = new Map<string, DemoCardImage>();
  const svg = (id: string, markup: string) => images.set(id, { bytes: enc.encode(markup).slice().buffer as ArrayBuffer, type: "image/svg+xml" });
  type Card = sponsorValues.BusinessCard;
  const card = (id: string, daysAgo: number, f: Partial<Card>): Card => ({
    id, companyName: null, personName: null, department: null, title: null, email: null, phone: null, note: null,
    hasImage: false, version: 1, createdBy: "usr_sponsor" as Card["createdBy"], createdByName: "鈴木 一郎",
    createdAt: at(daysAgo), updatedAt: at(daysAgo), ...f,
  });
  const cards: Card[] = [
    card("card_demo_1", 1, {
      companyName: "株式会社北陸テック", personName: "山田 太郎", department: "事業開発部", title: "部長",
      email: "yamada@hokuriku-tech.example.jp", phone: "076-123-4567", note: "北陸ITカンファレンスの懇親会で名刺交換。協賛に前向き、来週資料を送る。", hasImage: true,
    }),
    card("card_demo_2", 3, {
      companyName: "金沢クラウド合同会社", personName: "中村 花", department: "マーケティング部", title: "マネージャー",
      email: "nakamura@kanazawa-cloud.example.jp", phone: "090-1234-5678", note: "ブース出展に興味あり。予算は春に確定。", hasImage: true,
      createdBy: ME_ID as Card["createdBy"], createdByName: "デモ 管理者",
    }),
    // 写真なし (手入力だけで登録した名刺)。
    card("card_demo_3", 6, {
      companyName: "一般社団法人 加賀デジタル協会", personName: "小松 健", title: "理事", email: "komatsu@kaga-digital.example.jp",
      note: "後援の相談先として紹介してもらった。",
    }),
    // 同じ企業の別の担当者 (表記ゆれ「（株）」・別メンバーが登録) → 企業タブで 1 社にまとまる。
    card("card_demo_5", 9, {
      companyName: "（株）北陸テック", personName: "川口 恵", department: "人事部", title: "採用担当",
      email: "kawaguchi@hokuriku-tech.example.jp", note: "学生向けハッカソンの後援に関心あり。", createdByName: "佐藤 三郎",
    }),
    // メール連携の見本: 名刺のアドレスとのメールは、同じ会社の営業先 (輪島メディア / 能美ロボティクス) として数える。
    card("card_demo_6", 2, {
      companyName: "輪島メディア株式会社", personName: "田中 美咲", department: "広報部", title: "課長", email: "tanaka@wajima-media.example.jp",
      note: "Hackit の会場で名刺交換。協賛の案内を送る。",
    }),
    card("card_demo_7", 8, {
      companyName: "能美ロボティクス（株）", personName: "加藤 誠", department: "技術開発部", title: "部長", email: "kato@nomi-robotics.example.jp",
    }),
    // テキスト未入力 (写真だけ撮って後で入力する想定)。
    card("card_demo_4", 0, { hasImage: true, createdBy: ME_ID as Card["createdBy"], createdByName: "デモ 管理者" }),
  ];
  svg("card_demo_1", demoCardSvg("株式会社北陸テック", "山田 太郎", "事業開発部 部長", "#2f6fde"));
  svg("card_demo_2", demoCardSvg("金沢クラウド合同会社", "中村 花", "マーケティング部 マネージャー", "#1f9d6b"));
  svg("card_demo_4", demoCardSvg("能登ソフトウェア株式会社", "石川 翔", "代表取締役", "#d9822b"));

  let seq = 0;
  const FIELDS = ["companyName", "personName", "department", "title", "email", "phone", "note"] as const;
  const pick = (body: any): Partial<Card> =>
    Object.fromEntries(FIELDS.filter((k) => body && k in body).map((k) => [k, body[k] == null || String(body[k]).trim() === "" ? null : String(body[k]).trim()]));
  const err = (code: string, status: number) => json({ error: { code, message: code, retryable: false } }, status);
  // Blob.arrayBuffer が無い環境 (jsdom) は FileReader で読む。
  const readBytes = async (raw: unknown): Promise<ArrayBuffer | null> => {
    if (typeof Blob === "undefined" || !(raw instanceof Blob)) return null;
    if (typeof raw.arrayBuffer === "function") return raw.arrayBuffer();
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as ArrayBuffer);
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(raw);
    });
  };

  // 営業進捗。企業はすべて架空。card_demo_1 / 5 と同じ会社名の行は詳細に名刺が出る。
  type Lead = sponsorValues.SponsorLead;
  const lead = (id: string, daysAgo: number, f: Partial<Lead> & Pick<Lead, "companyName">): Lead => ({
    id, industry: "IT・SaaS", owner: null, contactName: null, contactRole: null, contactEmail: null, source: null, contactType: null,
    evidence: null, priority: null, plan: null, status: "未接触", firstContactOn: null, lastContactOn: null, proposedOn: null, agreedOn: null, nextAction: null, nextActionOn: null,
    expectedAmount: null, confidence: null, budgetPeriod: null, decisionPeriod: null, note: null,
    version: 1, createdBy: "usr_sponsor" as Lead["createdBy"], createdByName: "鈴木 一郎", createdAt: at(daysAgo), updatedAt: at(daysAgo), ...f,
  });
  const dayOn = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const leads: Lead[] = [
    lead("lead_demo_1", 1, {
      companyName: "株式会社北陸テック", owner: "鈴木", contactName: "山田 太郎", contactRole: "事業開発部 部長", contactEmail: "yamada@hokuriku-tech.example.jp",
      source: "北陸ITカンファレンス", contactType: "イベントで面識あり", priority: "S", plan: "Gold", status: "条件調整", firstContactOn: dayOn(-40), lastContactOn: dayOn(-3), proposedOn: dayOn(-3),
      nextAction: "協賛内容の最終確認", nextActionOn: dayOn(4), expectedAmount: 300000, confidence: "高", budgetPeriod: "2026年度下期", decisionPeriod: "12月", note: "ロゴ掲載に加えて登壇枠を希望。",
    }),
    lead("lead_demo_2", 2, {
      companyName: "金沢クラウド合同会社", owner: "前田", contactName: "中村 花", source: "紹介（OB）", contactType: "過去に協賛あり", priority: "A", plan: "Silver",
      status: "内諾", firstContactOn: dayOn(-60), lastContactOn: dayOn(-7), proposedOn: dayOn(-30), agreedOn: dayOn(-1), nextAction: "契約書を送付", nextActionOn: dayOn(-2), expectedAmount: 100000, confidence: "高",
    }),
    lead("lead_demo_3", 3, {
      companyName: "能登ソフトウェア株式会社", owner: "鈴木", source: "問い合わせフォーム", contactType: "問い合わせのみ", priority: "A", plan: "未定",
      status: "社内検討", firstContactOn: dayOn(-20), lastContactOn: dayOn(-10), proposedOn: dayOn(-10), nextAction: "検討状況を確認", nextActionOn: dayOn(1),
    }),
    lead("lead_demo_4", 5, {
      companyName: "加賀データサービス株式会社", owner: "森", contactEmail: "sato@kaga-data.example.jp", source: "インターン", contactType: "インターン先", priority: "B", status: "提案予定",
      firstContactOn: dayOn(-14), lastContactOn: dayOn(-5), nextAction: "協賛資料を作成", nextActionOn: dayOn(6),
    }),
    lead("lead_demo_5", 6, {
      companyName: "白山モビリティ株式会社", industry: "製造", owner: "前田", source: "知人の紹介", contactType: "担当者を確認中", priority: "B", status: "返信あり",
      firstContactOn: dayOn(-9), lastContactOn: dayOn(-4), nextAction: "打ち合わせ日程の調整",
    }),
    lead("lead_demo_6", 7, { companyName: "七尾ネットワークス株式会社", industry: "通信", owner: "森", source: "Hackit", priority: "B", status: "初回連絡", firstContactOn: dayOn(-6) }),
    lead("lead_demo_7", 8, { companyName: "小松リサーチ株式会社", industry: "コンサル", source: "Hackit", status: "初回連絡", firstContactOn: dayOn(-5) }),
    // メール連携の見本: 未接触・担当者メールは空。名刺 (card_demo_6) のアドレス宛てに送ると 初回連絡 + 日付が入り、
    // 同じドメインでも名刺に無いアドレス (info@…) 宛てでは何も変わらない。
    lead("lead_demo_8", 9, { companyName: "輪島メディア株式会社", industry: "広告・メディア", owner: "松島", source: "知人の紹介", status: "未接触" }),
    lead("lead_demo_9", 10, { companyName: "珠洲エナジー株式会社", industry: "インフラ", source: "紹介候補", status: "未接触" }),
    lead("lead_demo_10", 12, {
      companyName: "松任システムズ株式会社", owner: "鈴木", source: "インターン", contactType: "インターン先", plan: "その他", status: "見送り",
      firstContactOn: dayOn(-50), lastContactOn: dayOn(-30), expectedAmount: 0, note: "今年度の予算が確保できず見送り。",
    }),
    // 返信まで進んだのに初回連絡日が空 (取り込んだ行) → 「メールから日付を補完」で過去の送受信から埋まる。
    lead("lead_demo_11", 4, {
      companyName: "能美ロボティクス株式会社", industry: "製造", owner: "鈴木", contactName: "加藤 誠", source: "Hackit", status: "返信あり",
    }),
  ];
  const mailDemo = createSponsorMailDemo(leads, cards);
  // 目標管理の実績。スポンサーの目標タブと同じ数字になるよう、同じ見本の企業から数える。
  const actuals = (month: string): Partial<Record<goalValues.GoalMetric, number>> => {
    const inMonth = (on: string | null) => on?.startsWith(`${month}-`) ?? false;
    const agreed = leads.filter((l) => inMonth(l.agreedOn) && l.status !== "見送り");
    return {
      sponsor_contacted: leads.filter((l) => inMonth(l.firstContactOn)).length,
      sponsor_proposed: leads.filter((l) => inMonth(l.proposedOn)).length,
      sponsor_agreed: agreed.length,
      sponsor_amount: agreed.reduce((sum, l) => sum + (l.expectedAmount ?? 0), 0),
    };
  };
  let leadSeq = 0;
  const LEAD_FIELDS = [
    "companyName", "industry", "owner", "contactName", "contactRole", "contactEmail", "source", "contactType", "evidence", "priority", "plan", "status",
    "firstContactOn", "lastContactOn", "proposedOn", "agreedOn", "nextAction", "nextActionOn", "expectedAmount", "confidence", "budgetPeriod", "decisionPeriod", "note",
  ] as const;
  const pickLead = (b: any): Partial<Lead> => Object.fromEntries(LEAD_FIELDS.filter((k) => b && k in b).map((k) => [k, b[k] === "" ? null : b[k]]));
  const addLead = (b: any, at: string): Lead => {
    const u = me();
    const l: Lead = { ...lead(`lead_demo_new_${++leadSeq}`, 0, { companyName: "" }), ...pickLead(b), createdBy: u.id as Lead["createdBy"], createdByName: u.displayName, createdAt: at, updatedAt: at };
    leads.push(l);
    return l;
  };

  function handleLeads(method: string, pathname: string, body: any, now: string): Response | null {
    const base = "/api/v1/members/sponsor/leads";
    if (pathname === base) {
      if (method === "GET") return json({ leads: [...leads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((l) => ({ ...l })) });
      if (method === "POST") {
        const l = addLead(body, now);
        Object.assign(l, sponsorValues.applyLeadMilestones("未接触", l, [], sponsorValues.jstDate(now)));
        return json({ ...l }, 201);
      }
      return null;
    }
    if (pathname === `${base}/import` && method === "POST") {
      const seen = new Set(leads.map((l) => sponsorValues.companyKey(l.companyName)));
      const created: Lead[] = [];
      for (const row of body?.leads ?? []) {
        const key = sponsorValues.companyKey(row.companyName);
        if (seen.has(key)) continue;
        seen.add(key);
        created.push({ ...addLead(row, now) });
      }
      return json({ leads: created, skipped: (body?.leads?.length ?? 0) - created.length }, 201);
    }
    const l = leads.find((x) => x.id === decodeURIComponent(pathname.slice(base.length + 1)));
    if (!l) return err("SPONSOR_LEAD_NOT_FOUND", 404);
    if (method === "GET") return json({ ...l });
    if (method === "PATCH") {
      if (body?.expectedVersion !== l.version) return err("SPONSOR_VERSION_CONFLICT", 409);
      const patch = pickLead(body);
      const prevStatus = l.status;
      Object.assign(l, sponsorValues.applyLeadMilestones(prevStatus, { ...l, ...patch }, Object.keys(patch), sponsorValues.jstDate(now)));
      l.version += 1;
      l.updatedAt = now;
      return json({ ...l });
    }
    if (method === "DELETE") {
      leads.splice(leads.indexOf(l), 1);
      return json(null, 204);
    }
    return null;
  }

  async function handle(method: string, pathname: string, body: any, raw: unknown, headers: Headers): Promise<Response | null> {
    if (!pathname.startsWith("/api/v1/members/sponsor/")) return null;
    const now = new Date().toISOString();
    const mailHit = mailDemo.handle(method, pathname, body);
    if (mailHit) return mailHit;
    if (pathname.startsWith("/api/v1/members/sponsor/leads")) return handleLeads(method, pathname, body, now);
    if (pathname === "/api/v1/members/sponsor/cards") {
      if (method === "GET") return json({ cards: [...cards].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((c) => ({ ...c })) });
      if (method === "POST") {
        const u = me();
        const c = card(`card_demo_new_${++seq}`, 0, { ...pick(body), createdBy: u.id as Card["createdBy"], createdByName: u.displayName });
        c.createdAt = now;
        c.updatedAt = now;
        cards.push(c);
        return json({ ...c }, 201);
      }
      return null;
    }
    const m = /^\/api\/v1\/members\/sponsor\/cards\/([^/]+)(\/image)?$/.exec(pathname);
    if (!m) return null;
    const c = cards.find((x) => x.id === decodeURIComponent(m[1]!));
    if (!c) return err("SPONSOR_CARD_NOT_FOUND", 404);
    if (m[2]) {
      if (method === "GET") {
        const img = images.get(c.id);
        return img ? new Response(img.bytes, { status: 200, headers: { "content-type": img.type } }) : err("SPONSOR_IMAGE_NOT_FOUND", 404);
      }
      if (method === "PUT") {
        const type = (headers.get("content-type") ?? "").split(";")[0]!.trim();
        if (!sponsorValues.isCardImageType(type)) return err("VALIDATION_FAILED", 400);
        const bytes = await readBytes(raw);
        if (!bytes || bytes.byteLength === 0) return err("VALIDATION_FAILED", 400);
        if (bytes.byteLength > sponsorValues.CARD_IMAGE_MAX_BYTES) return err("PAYLOAD_TOO_LARGE", 413);
        images.set(c.id, { bytes, type });
        c.hasImage = true;
        c.version += 1;
        c.updatedAt = now;
        return json({ ...c });
      }
      return null;
    }
    if (method === "GET") return json({ ...c });
    if (method === "PATCH") {
      if (body?.expectedVersion !== c.version) return err("SPONSOR_VERSION_CONFLICT", 409);
      Object.assign(c, pick(body));
      c.version += 1;
      c.updatedAt = now;
      return json({ ...c });
    }
    if (method === "DELETE") {
      cards.splice(cards.indexOf(c), 1);
      images.delete(c.id);
      return json(null, 204);
    }
    return null;
  }

  return { handle, actuals, recordMail: mailDemo.recordMail };
}

/** A `fetch` that serves the demo feature surface, delegating boot + unknown
 *  routes to the offline boot mock. Feed to createApiClient({ fetchImpl }). */
export function createDemoFetch(): typeof fetch {
  const boot = createMockFetch({
    me: DEMO_ME,
    home: {
      upcomingEvents: EVENTS.slice(0, 2),
      unreadCount: NOTIFICATIONS.filter((n) => n.readAt === null).length,
      // Task breakdown derived from the seeded task list (same shape the gateway BFF
      // aggregates from task-service), so the demo dashboard reads like live data.
      taskSummary: {
        total: TASKS.length,
        byStatus: TASKS.reduce(
          (acc, t) => {
            acc[t.status] += 1;
            return acc;
          },
          { todo: 0, in_progress: 0, blocked: 0, done: 0, cancelled: 0 } as Record<task.TaskStatus, number>,
        ),
      },
      // Illustrative free-tier snapshot (same projection the BFF derives from usage-meter).
      usageSummary: {
        metrics: [
          { key: "kv_reads_day", label: "KV 読み取り(日)", pct: 58.2 },
          { key: "d1_rows_read_day", label: "D1 行読み取り(日)", pct: 41.0 },
          { key: "workers_requests_day", label: "Workers リクエスト(日)", pct: 9.4 },
          { key: "emails_month", label: "メール送信(月)", pct: 22.5 },
        ],
        worst: { key: "kv_reads_day", label: "KV 読み取り(日)", pct: 58.2 },
      },
      // 運営メンバー / チーム — matches the seeded roster below (6 teams, 17 members).
      orgStats: { members: 17, teams: 6 },
      partialErrors: [],
    },
  });
  // Mutable roster state for the interactive admin console (create/edit/assign).
  const roster = createRosterStore();
  // Mutable Inbox + Sent folders (read-state persists; a demo send lands in Sent).
  const mailStore = createMailStore();
  // Mutable Hackit Drive sharing state (grant/change/revoke/link toggle persist).
  const driveShareStore = createDriveShareStore();
  const driveGoogleStore = createDriveGoogleDemoStore();
  // カレンダー > ミーティング (fake Meet links; nothing reaches Google).
  const meetingsStore = createMeetingsDemoStore();
  // 定例 Meeting: カレンダーの繰り返しミーティングに Drive の議事録・資料 (demo はダミー) を紐付ける。
  const teireiStore = createTeireiDemoStore(() => meetingsStore.list(), () => currentMe().user);
  // Mutable 運営メンバー store (teams + members CRUD persists for the session).
  const membersStore = createMembersStore();
  // 人事 > 面談申し込みフォーム (回答は上の人事 demo の POST /applicants を通して応募者になる)。
  const hrInterviewFormStore = createHrInterviewFormDemoStore({
    createApplicant: async (body) =>
      (await membersStore.handle("POST", "/api/v1/members/hr/applicants", new URL("https://demo.local"), body)!.json()) as hr.ApplicantDetail,
    listApplicants: async () =>
      (await membersStore.handle("GET", "/api/v1/members/hr/applicants", new URL("https://demo.local"), undefined)!.json()) as hr.ListApplicantsResponse,
    addNote: async (id, text) => {
      membersStore.handle("POST", `/api/v1/members/hr/applicants/${id}/notes`, new URL("https://demo.local"), { body: text });
    },
  });
  // 人事 > 面談 (応募者は上の人事 demo を読み、予約で面談確定へ動かす)。
  const hrApplicants = async () =>
    (await membersStore.handle("GET", "/api/v1/members/hr/applicants", new URL("https://demo.local"), undefined)!.json()) as hr.ListApplicantsResponse;
  const moveApplicant = async (id: string, stage: hr.ApplicantStage, interviewAt: string | null) => {
    const a = (await hrApplicants()).applicants.find((x) => x.id === id);
    if (!a) return;
    const base = `/api/v1/members/hr/applicants/${id}`;
    membersStore.handle("PATCH", base, new URL("https://demo.local"), { interviewAt, expectedVersion: a.version });
    membersStore.handle("POST", `${base}/stage`, new URL("https://demo.local"), { stage, expectedVersion: a.version + 1 });
  };
  const hrInterviewsStore = createHrInterviewsDemoStore({
    listApplicants: async () => {
      await hrInterviewFormStore.handle("GET", "/api/v1/members/hr/interview-form", new URL("https://demo.local"), undefined);
      return hrApplicants();
    },
    confirmInterview: (id, at) => moveApplicant(id, "interview_set", at),
    cancelInterview: (id) => moveApplicant(id, "scheduling", null),
  });
  // Read-mostly chat channel set (全体 / チーム別 / 役割別) for the sidebar.
  const chatStore = createChatStore({ addUsers: roster.addUsers, activeMembers: roster.activeMembers });
  // LP流入ログ (90日分・固定シードで生成) + 発行済み流入URL — LP管理の流入URL/ログ管理タブ。
  const lpStore = createLpStore();
  // LP チケット販売（券種・入力項目・購入者）— LP管理のチケットタブ。
  const lpTicketsStore = createLpTicketsStore();
  // LP 登壇者募集（入力項目・応募の選考）— LP管理の登壇者募集タブ。
  const lpProposalsStore = createLpProposalsStore();
  const lpInsightsStore = createDemoLpInsightsStore();
  const lpSponsorStore = createDemoLpSponsorStore((import.meta.env.VITE_LP_PUBLIC_URL as string | undefined) || DEMO_LP_URL);
  // スポンサー: 名刺 (写真は生バイトで受けて、そのまま返す)。
  const accountingStore = createAccountingStore(() => currentMe().user);
  const slackBotStore = createSlackBotDemoStore(() => currentMe().user);
  const goalsStore = createGoalsStore(() => currentMe().user, () => membersStore.listTeams(), (m) => sponsorStore.actuals(m));
  const sponsorStore = createSponsorStore(() => currentMe().user);
  // LP 公開設定（下書き・本番反映）。本番の release は上の 3 つの store が正本。
  const lpSiteConfigStore = createLpSiteConfigStore({
    publish: lpStore.publish,
    tickets: lpTicketsStore.settings,
    proposals: lpProposalsStore.settings,
  });

  const demoFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    const method = (init?.method ?? "GET").toUpperCase();
    // Parse the JSON body once for the roster store's mutation handlers.
    let parsedBody: unknown;
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = undefined;
      }
    }
    // 代理表示: the shared deny list, refused exactly as the gateway does.
    {
      const imp = readImpersonation();
      const blocked = imp ? authValues.impersonationBlockReason(method, url.pathname) : null;
      if (blocked) return problem("IMPERSONATION_ACTION_BLOCKED", authValues.IMPERSONATION_BLOCKED_MESSAGE, 403, { reason: blocked });
      if (method === "POST" && url.pathname === "/api/v1/auth/impersonation/stop") {
        if (!imp) return problem("AUTH_NOT_IMPERSONATING", "This session is not an impersonation", 409);
        writeImpersonation(null);
        const me = currentMe();
        return json({ session: { userId: me.user.id, client: "web", sessionExpiresAt: me.sessionExpiresAt } });
      }
      const start = /^\/api\/v1\/admin\/users\/([^/]+)\/impersonation$/.exec(url.pathname);
      if (start && method === "POST") {
        const actor = signedInAccount();
        if (!actor.permissions.includes(authValues.IMPERSONATE_PERMISSION)) return problem("FORBIDDEN", "missing identity:impersonate", 403);
        const uid = decodeURIComponent(start[1]!);
        const detailRes = roster.handle("GET", `/api/v1/identity/users/${encodeURIComponent(uid)}`, url, undefined);
        if (!detailRes || !detailRes.ok) return problem("NOT_FOUND", "user not found", 404);
        const target = (await detailRes.json()) as identity.IdentityUserDetail;
        const refusal = authValues.impersonationRefusal({
          actorId: actor.id,
          actorImpersonating: imp !== null,
          target: { id: target.id, status: target.status, roleIds: target.roleIds, holdsImpersonate: target.permissions.includes(authValues.IMPERSONATE_PERMISSION) },
        });
        if (refusal) return problem("AUTH_IMPERSONATION_NOT_ALLOWED", "This member cannot be impersonated", 403, { reason: refusal });
        const startedAt = Date.now();
        const next: DemoImpersonation = {
          actorId: actor.id,
          subject: { id: target.id, displayName: target.displayName, email: target.email, permissions: target.permissions },
          startedAt,
          expiresAt: startedAt + authValues.IMPERSONATION_DEFAULT_TTL_SEC * 1000,
        };
        writeImpersonation(next);
        const res: authTypes.StartImpersonationResponse = {
          impersonation: { actorId: actor.id, subjectId: target.id, startedAt, expiresAt: next.expiresAt },
        };
        return json(res);
      }
    }
    // /me reflects the ACTIVE demo account (localStorage-selected) so switching accounts
    // and reloading re-scopes the whole shell — the header title, permissions and mail.
    if (method === "GET" && url.pathname === "/api/v1/me") return json(currentMe());
    // Staging debug menu (demo twin of auth-service /auth/demo-accounts + demo-login {email}):
    // switching just re-points the active demo account; the reload re-scopes everything.
    if (method === "GET" && url.pathname === "/api/v1/auth/demo-accounts") return json(demoAccountsResponse());
    if (method === "POST" && url.pathname === "/api/v1/auth/demo-login") {
      const email = (parsedBody as authTypes.DemoLoginRequest | undefined)?.email?.trim().toLowerCase();
      const target = email ? DEMO_ACCOUNTS.find((a) => a.email === email) : DEMO_ACCOUNTS[0];
      if (!target) return problem("AUTH_NOT_ON_ALLOWLIST", "This account is not permitted to log in", 403);
      try {
        globalThis.localStorage?.setItem(DEMO_ACCOUNT_STORAGE_KEY, target.id);
      } catch {
        // storage blocked: the switch can't persist across the reload
      }
      return json({ token: "demo", session: null });
    }
    // Self password change (#155): demo accepts any current password and reports
    // success (204) so the 設定 → パスワード変更 flow is exercisable end-to-end offline.
    // Nothing is persisted — the demo session is stateless for credentials.
    if (method === "POST" && url.pathname === "/api/v1/me/password") return json(null, 204);
    // アカウント設定の「本人の情報 / 運営での情報」= 名簿の自分の行。
    if ((method === "GET" || method === "POST") && url.pathname === "/api/v1/me/participation") {
      return membersStore.selfEntry(currentMe().user.id, method, parsedBody);
    }

    // Registering a meeting takes seconds against Google; keep 「作成中…」 visible like production.
    if (method === "POST" && url.pathname === "/api/v1/meetings") await new Promise((r) => setTimeout(r, 3_000));

    // 参加届からのアカウント発行 (gateway-owned・members:onboard_mail)。ロールは送らせず一般メンバー
    // 固定・対象は参加届の「アカウントの無い人」だけ。案内メールは実際には送らない。
    {
      const ob = /^\/api\/v1\/admin\/participation\/([^/]+)\/onboard-account$/.exec(url.pathname);
      if (ob && method === "POST") {
        if (!currentAccount().permissions.includes("members:onboard_mail")) {
          return problem("FORBIDDEN", "permission denied: members:onboard_mail", 403);
        }
        const req = (parsedBody ?? {}) as { localPart?: unknown; sendAccountMail?: unknown };
        const localPart = typeof req.localPart === "string" ? req.localPart.trim().toLowerCase() : "";
        if (!/^[a-z0-9._%+-]{1,64}$/.test(localPart)) {
          return problem("VALIDATION_FAILED", "メールアドレスは半角英小文字・数字と . _ % + - で入力してください", 400, [{ field: "localPart", reason: "invalid" }]);
        }
        if (["info", "archive", "admin", "administrator", "root", "postmaster", "hostmaster", "webmaster", "abuse", "security", "noreply", "no-reply", "mailer-daemon", "support", "contact", "hello", "staff", "hr", "system"].includes(localPart)) {
          return problem("VALIDATION_FAILED", `${localPart}@ は運営用のアドレスなので発行できません`, 400, [{ field: "localPart", reason: "reserved" }]);
        }
        const target = membersStore.onboardTarget(decodeURIComponent(ob[1]!));
        if (target instanceof Response) return target;
        const made = roster.onboard(localPart, target.participation.name);
        if (made instanceof Response) return made;
        const linked = membersStore.linkOnboarded(target.member, made.user.id);
        const to = (linked.gmail ?? "").trim() || null;
        const requested = req.sendAccountMail === true;
        return json({ address: made.address, identityUserId: made.user.id, member: linked, accountMail: { requested, sent: requested && to !== null, to } }, 201);
      }
    }

    // 面談結果の登録 (gateway-owned・hr:write + members:onboard_mail)。合格は上と同じ demo の発行を使う。
    // メールは送らない (window.__dubDemoHrMails に積むだけ)。
    {
      const ir = /^\/api\/v1\/admin\/hr\/applicants\/([^/]+)\/interview-result$/.exec(url.pathname);
      if (ir && method === "POST") {
        const perms = currentAccount().permissions;
        if (!perms.includes("members:onboard_mail") || !perms.includes("hr:write")) {
          return problem("FORBIDDEN", "permission denied: hr:write + members:onboard_mail", 403);
        }
        const req = (parsedBody ?? {}) as { decision?: unknown; reason?: unknown; includeReasonInMail?: unknown; localPart?: unknown; teamIds?: unknown; leaderId?: unknown; eventId?: unknown };
        if (!hrResultValues.isInterviewDecision(req.decision)) return problem("VALIDATION_FAILED", "合否を選んでください", 400, [{ field: "decision", reason: "invalid" }]);
        const reason = typeof req.reason === "string" ? req.reason.trim() : "";
        if (!reason) return problem("VALIDATION_FAILED", "理由を入力してください", 400, [{ field: "reason", reason: "required" }]);
        const localPart = typeof req.localPart === "string" ? req.localPart.trim().toLowerCase() : "";
        if (req.decision === "pass" && !/^[a-z0-9._%+-]{1,64}$/.test(localPart)) {
          return problem("VALIDATION_FAILED", "メールアドレスは半角英小文字・数字と . _ % + - で入力してください", 400, [{ field: "localPart", reason: "invalid" }]);
        }
        await new Promise((r) => setTimeout(r, 600)); // 発行と送信の待ちを本番らしく見せる
        return membersStore.hrRegisterResult(
          decodeURIComponent(ir[1]!),
          {
            decision: req.decision,
            reason,
            includeReasonInMail: req.includeReasonInMail === true,
            ...(Array.isArray(req.teamIds) ? { teamIds: req.teamIds.filter((t): t is string => typeof t === "string") } : {}),
            ...(typeof req.leaderId === "string" ? { leaderId: req.leaderId } : {}),
            ...(typeof req.eventId === "string" ? { eventId: req.eventId } : {}),
          },
          (displayName) => {
            const made = roster.onboard(localPart, displayName);
            return made instanceof Response ? made : { identityUserId: made.user.id, address: made.address };
          },
        );
      }
    }

    // アカウント発行メール (gateway-owned): member Gmail (to) + login (cc). Nothing is sent.
    {
      const am = /^\/api\/v1\/admin\/users\/([^/]+)\/account-mail$/.exec(url.pathname);
      if (am && method === "POST") {
        const uid = decodeURIComponent(am[1]!);
        const linked = membersStore.findByIdentity(uid);
        const gmail = (linked?.gmail ?? "").trim();
        if (!linked || !gmail) return problem("VALIDATION_FAILED", "運営メンバーの Gmail が登録されていません", 400);
        const res: authTypes.AdminSendAccountMailResponse = {
          ok: true,
          to: gmail,
          cc: roster.findUser(uid)?.email ?? "",
          appUrl: commonValues.PUBLIC_APP_BASE_URL,
          passwordSource: "existing",
          messageId: `demo_msg_${Date.now()}`,
        };
        return json(res);
      }
      // Admin password issue / view (メール名簿の右ペイン): generated on demand, never stored.
      const pw = /^\/api\/v1\/admin\/users\/([^/]+)\/password$/.exec(url.pathname);
      if (pw && method === "POST") {
        const generated = !(parsedBody as authTypes.AdminSetPasswordRequest | undefined)?.password;
        const res: authTypes.AdminSetPasswordResponse = generated
          ? { ok: true, password: `Demo-${Math.random().toString(36).slice(2, 10)}` }
          : { ok: true };
        return json(res);
      }
      if (pw && method === "GET") {
        const uid = decodeURIComponent(pw[1]!);
        const res: authTypes.AdminViewPasswordResponse = { userId: uid, email: roster.findUser(uid)?.email ?? "", password: "Demo-pass-1234" };
        return json(res);
      }
    }

    const hrInterviewsHit = await hrInterviewsStore.handle(method, url.pathname, parsedBody);
    if (hrInterviewsHit) return hrInterviewsHit;

    const hrFormHit = await hrInterviewFormStore.handle(method, url.pathname, url, parsedBody);
    if (hrFormHit) return hrFormHit;

    // スポンサーの目標タブ (/members/sponsor/goals) も目標管理の KPI から作るので先に見る。
    const goalsHit = goalsStore.handle(method, url.pathname, url, parsedBody);
    if (goalsHit) return goalsHit;

    const sponsorHit = await sponsorStore.handle(method, url.pathname, parsedBody, init?.body, new Headers(init?.headers));
    if (sponsorHit) return sponsorHit;

    // メールを送ったら、宛先がスポンサーの営業先なら進捗を進める (本番の mail-gateway → member-service 通知の代わり)。
    if (method === "POST" && url.pathname === "/api/v1/mail/outbox") {
      const res = mailStore.handle(method, url.pathname, url, parsedBody, new Headers(init?.headers));
      if (res?.ok) {
        const sent = (parsedBody ?? {}) as Partial<mail.SendMailRequest>;
        const me = currentMe().user;
        sponsorStore.recordMail("sent", [...(sent.to ?? []), ...(sent.cc ?? [])].map((a) => a.email), new Date().toISOString(), me.email ?? null);
      }
      if (res) return res;
    }
    const slackBotHit = slackBotStore.handle(method, url.pathname, parsedBody);
    if (slackBotHit) return slackBotHit;
    const teireiHit = teireiStore.handle(method, url.pathname, parsedBody);
    if (teireiHit) return teireiHit;
    const accountingHit = accountingStore.handle(method, url.pathname, parsedBody);
    if (accountingHit) return accountingHit;

    const hit =
      roster.handle(method, url.pathname, url, parsedBody) ??
      mailStore.handle(method, url.pathname, url, parsedBody, new Headers(init?.headers)) ??
      driveGoogleStore.handle(method, url.pathname, parsedBody) ??
      meetingsStore.handle(method, url.pathname, parsedBody, url) ??
      driveShareStore.handle(method, url.pathname, url, parsedBody) ??
      membersStore.handle(method, url.pathname, url, parsedBody) ??
      chatStore.handle(method, url.pathname, url, parsedBody) ??
      lpStore.handle(method, url.pathname, url, parsedBody) ??
      lpTicketsStore.handle(method, url.pathname, url, parsedBody) ??
      lpProposalsStore.handle(method, url.pathname, url, parsedBody) ??
      lpSponsorStore.handle(method, url.pathname, url, parsedBody) ??
      lpInsightsStore.handle(method, url.pathname, url) ??
      lpSiteConfigStore.handle(method, url.pathname, url, parsedBody) ??
      matchDemoRoute(method, url.pathname, url, parsedBody);
    if (hit) return hit;
    // Boot surface (/bff/home, /auth/*) + NOT_FOUND for everything else.
    return boot(input, init);
  };

  return demoFetch as unknown as typeof fetch;
}

/** True when the shell should boot the demo transport (VITE_DEMO=1 / true). */
export function isDemoEnabled(env: { VITE_DEMO?: string } | undefined): boolean {
  return env?.VITE_DEMO === "true" || env?.VITE_DEMO === "1";
}
