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
import type { auditLog, chat, event, gantt, gateway, identity, mail, notification, task } from "@dub/types";
// Value import (namespace) for the frozen RBAC catalog served to the admin screen.
import { identity as identityValues, appRegistry } from "@dub/types";
import { createMockFetch } from "./mock-api-client.tsx";

const ORG = "org_demo";
const ME_ID = "usr_demo";

// Broad permission set: every primary nav item + its detail screens render.
// Demo-only — the real gateway is authoritative; this just unlocks the UI.
const DEMO_PERMISSIONS: identity.PermissionKey[] = [
  "identity:read",
  "identity:admin",
  "event:read",
  "event:write",
  "event:admin",
  "task:read",
  "task:write",
  "task:delete",
  "file:read",
  "notif:inbox:self",
  "notif:prefs:self",
  "notif:broadcast_publish",
  "mail:read",
  "mail:send",
  "mail:admin",
  "chat:create",
  "chat:delete",
  "chat:moderate",
  "audit:read",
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
    archivedAt: null,
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
    actions: [
      { id: "act_1", eventId: "evt_1", kind: "task_management", title: "会場設営タスク" },
      { id: "act_2", eventId: "evt_1", kind: "announcement", title: "参加者への案内メール" },
    ],
  },
  evt_2: {
    version: 1,
    id: "evt_2",
    orgId: ORG,
    title: "運営定例ミーティング",
    description: "運営コアの週次定例。進捗共有・課題出し・次アクション決定。",
    phase: "planning",
    startsAt: "2026-08-12T09:00:00Z",
    endsAt: "2026-08-12T10:00:00Z",
    archivedAt: null,
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-08-10T00:00:00Z",
    actions: [],
  },
  evt_3: {
    version: 1,
    id: "evt_3",
    orgId: ORG,
    title: "学生ハッカソン Hackit 秋",
    description: "学生向け1日ハッカソン。チーム開発とLT発表。",
    phase: "open",
    startsAt: "2026-09-01T00:00:00Z",
    endsAt: "2026-09-01T09:00:00Z",
    archivedAt: null,
    createdAt: "2026-06-15T00:00:00Z",
    updatedAt: "2026-08-11T00:00:00Z",
    actions: [],
  },
};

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
    // grandchild of tsk_1 (child of tsk_4) — the 3rd WBS level. Must exist in the task
    // store too, else TaskWorkspacePage intersects it out of the gantt (filteredDto).
    version: 1, id: "tsk_8", eventId: "evt_1", title: "受付端末セットアップ", description: null,
    status: "todo", priority: "medium", assigneeId: null, teamId: "team_hq", dueAt: "2026-07-30T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-11T00:00:00Z", updatedAt: "2026-07-28T00:00:00Z",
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
  {
    // 統括チーム(team_hq) の別トップレベルタスク。tsk_4(team_hq・tsk_1配下の子)から見て
    // 「別スコープ・同一チーム」の先行候補になる（ADR-0006: クロススコープ依存のデモ用）。
    version: 1, id: "tsk_7", eventId: "evt_1", title: "統括: 全体進行レビュー", description: "各チームの進捗を統括レビュー",
    status: "todo", priority: "high", assigneeId: ME_ID, teamId: "team_hq", dueAt: "2026-08-07T09:00:00Z", origin: "internal",
    archivedAt: null, createdAt: "2026-07-16T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z",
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
];

const GANTT: Record<string, gantt.GanttChartDTO> = {
  evt_1: {
    eventId: "evt_1",
    rows: [
      // teamId is carried on the gantt rows (as gantt-service does) so the picker can
      // scope dependencies by team (ADR-0006: 同一チームのみ・別スコープ可).
      { taskId: "tsk_1", title: "登壇者スケジュール確定", startsAt: "2026-07-28T00:00:00Z", endsAt: "2026-08-03T00:00:00Z", progressPercent: 40, assigneeId: ME_ID, teamId: "team_hq", hasChildren: true },
      // child of tsk_1 (same 統括チーム) — placed right after its parent so the WBS is
      // contiguous; used to prove the team rail stays straight across an indented child.
      { taskId: "tsk_4", title: "受付システム連携確認", startsAt: "2026-07-25T00:00:00Z", endsAt: "2026-08-02T00:00:00Z", progressPercent: 0, assigneeId: null, teamId: "team_hq", parentTaskId: "tsk_1", depth: 1, hasChildren: true },
      // grandchild of tsk_1 (child of tsk_4) — a 3rd WBS level (depth 2). Proves recursive
      // collapse: folding tsk_1 (or tsk_4) must hide tsk_8 even while tsk_4's own toggle is open.
      { taskId: "tsk_8", title: "受付端末セットアップ", startsAt: "2026-07-26T00:00:00Z", endsAt: "2026-07-30T00:00:00Z", progressPercent: 0, assigneeId: null, teamId: "team_hq", parentTaskId: "tsk_4", depth: 2 },
      // tsk_7: another 統括チーム task at TOP LEVEL — a different scope from tsk_4, same team,
      // so it is a valid cross-scope predecessor candidate (and, once linked to the folded
      // child tsk_4, its arrow mid-anchors on the collapsed tsk_1 parent bar).
      { taskId: "tsk_7", title: "統括: 全体進行レビュー", startsAt: "2026-07-31T00:00:00Z", endsAt: "2026-08-07T00:00:00Z", progressPercent: 0, assigneeId: ME_ID, teamId: "team_hq" },
      { taskId: "tsk_2", title: "会場レイアウト図作成", startsAt: "2026-07-30T00:00:00Z", endsAt: "2026-08-04T00:00:00Z", progressPercent: 0, assigneeId: ME_ID, teamId: "team_dev" },
      { taskId: "tsk_3", title: "スポンサー請求書送付", startsAt: "2026-07-20T00:00:00Z", endsAt: "2026-07-25T00:00:00Z", progressPercent: 100, assigneeId: "usr_bob", teamId: "team_ops" },
      { taskId: "tsk_5", title: "運営ツール名簿連携", startsAt: "2026-07-29T00:00:00Z", endsAt: "2026-08-06T00:00:00Z", progressPercent: 30, assigneeId: ME_ID, teamId: "team_dev" },
      { taskId: "tsk_6", title: "当日タイムテーブル作成", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-08T00:00:00Z", progressPercent: 0, assigneeId: "usr_bob", teamId: "team_ops" },
    ],
    dependencies: [
      { id: "tsk_2->tsk_1", fromTaskId: "tsk_1", toTaskId: "tsk_2", type: "FS", lagDays: 0 },
      // Cross-scope, same-team (統括) edge (ADR-0006): tsk_7 (top-level) → tsk_4 (nested
      // under tsk_1). Visible on load; when tsk_1 is folded, the arrow re-anchors to the
      // MIDDLE of the tsk_1 parent bar (= a dependency to a child inside it).
      { id: "tsk_7->tsk_4", fromTaskId: "tsk_7", toTaskId: "tsk_4", type: "FS", lagDays: 0 },
    ],
  },
  evt_3: {
    eventId: "evt_3",
    rows: [
      { taskId: "hk_1", title: "Hackit: 会場・日程確定", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-20T00:00:00Z", progressPercent: 100, assigneeId: ME_ID },
      { taskId: "hk_2", title: "Hackit: 協賛・賞品調整", startsAt: "2026-08-10T00:00:00Z", endsAt: "2026-09-05T00:00:00Z", progressPercent: 50, assigneeId: "usr_bob" },
      { taskId: "hk_3", title: "Hackit: 募集LP・告知", startsAt: "2026-08-15T00:00:00Z", endsAt: "2026-09-10T00:00:00Z", progressPercent: 30, assigneeId: ME_ID },
      { taskId: "hk_4", title: "Hackit: 当日運営・審査", startsAt: "2026-09-20T00:00:00Z", endsAt: "2026-09-21T00:00:00Z", progressPercent: 0, assigneeId: ME_ID },
    ],
    dependencies: [
      { id: "hk_1->hk_4", fromTaskId: "hk_1", toTaskId: "hk_4", type: "FS", lagDays: 0 },
    ],
  },
};

// In-session task attachments store (file data-URLs / external URLs). Persists for the
// session so 添付 の 追加→サムネ→再オープンで残る that end-to-end. A reload resets it
// (demo transport). Mirrors task-service task_attachments; bodies are self-contained
// data: URLs (same $0 storage path the real feature ships).
const TASK_ATTACHMENTS: Record<string, task.TaskAttachment[]> = {};
let attSeq = 0;

// ── 送る・受け取る (task_requests) ─────────────────────────────────────────────
// マイタスクのチャット風タイムラインを demo で描くための依頼サンプル。ボール保持で左右:
//   incoming (toUserId = ME_ID)  → 自分がボール（承諾/却下する番）→ 右
//   outgoing (fromUserId = ME_ID) → 相手がボール（承認待ち・自分が渡した）→ 左（← を描く）
// state はすべて pending（やりとり中）。承諾/却下/取消は matchDemoRoute が in-session で確定。
const TASK_REQUESTS: task.TaskRequest[] = [
  // ── 受け取った依頼（自分がボール・右） ──
  {
    id: "treq_in_1",
    eventId: "evt_1",
    fromUserId: "usr_bob",
    toUserId: ME_ID,
    fromTeamId: "team_ops",
    toTeamId: "team_hq",
    title: "受付フローの最終レビューをお願いします",
    description: "当日の受付導線を通しでレビューしてほしいです。名簿連携の確認観点も添えました。\n・入場〜受付〜着席の待ち時間\n・当日名簿の同期タイミング",
    priority: "high",
    dueAt: "2026-08-18T09:00:00Z",
    sourceTaskId: null,
    state: "pending",
    declineReason: null,
    createdTaskId: null,
    createdAt: "2026-08-11T01:20:00Z",
    decidedAt: null,
    updatedAt: "2026-08-11T01:20:00Z",
    version: 1,
  },
  {
    id: "treq_in_2",
    eventId: "evt_3",
    fromUserId: "usr_carol",
    toUserId: ME_ID,
    fromTeamId: "team_dev",
    toTeamId: "team_hq",
    title: "Hackit 募集LPの文言チェック",
    description: "募集LPのコピーを最終チェックしてください。締切がタイトです。",
    priority: "urgent",
    dueAt: "2026-08-15T12:00:00Z",
    sourceTaskId: null,
    state: "pending",
    declineReason: null,
    createdTaskId: null,
    createdAt: "2026-08-12T03:05:00Z",
    decidedAt: null,
    updatedAt: "2026-08-12T03:05:00Z",
    version: 1,
  },
  // ── 送った依頼（相手がボール・左・← を描く） ──
  {
    id: "treq_out_1",
    eventId: "evt_1",
    fromUserId: ME_ID,
    toUserId: "usr_bob",
    fromTeamId: "team_hq",
    toTeamId: "team_ops",
    title: "スポンサー請求書の送付をお願いします",
    description: "確定した金額で請求書を送付してください。宛先リストは共有済みです。",
    priority: "medium",
    dueAt: "2026-08-20T09:00:00Z",
    sourceTaskId: null,
    state: "pending",
    declineReason: null,
    createdTaskId: null,
    createdAt: "2026-08-11T05:40:00Z",
    decidedAt: null,
    updatedAt: "2026-08-11T05:40:00Z",
    version: 1,
  },
  {
    id: "treq_out_2",
    eventId: "evt_3",
    fromUserId: ME_ID,
    toUserId: "usr_dave",
    fromTeamId: "team_hq",
    toTeamId: null,
    title: "当日運営スタッフの割り当て表を作成",
    description: "当日の運営・審査の担当割り当て表をドラフトしてください。",
    priority: "low",
    dueAt: null,
    sourceTaskId: null,
    state: "pending",
    declineReason: null,
    createdTaskId: null,
    createdAt: "2026-08-12T00:10:00Z",
    decidedAt: null,
    updatedAt: "2026-08-12T00:10:00Z",
    version: 1,
  },
];
// arrow-less cross-team links (承諾で生成される「お願いした/受け負った」ペア). 起点は空。
const TASK_CROSS_LINKS: task.TaskCrossLink[] = [];
let reqSeq = 0;

// In-session per-event detail store (イベント詳細ハブの "何でも貯める" — overview/memo/venue
// /links/contacts). GET returns defaults (version 0) until first save; PUT bumps version.
// Mirrors event-service /events/:id/details. A reload resets it (demo transport).
interface DemoEventDetailsData {
  overview: string;
  venue: string;
  access: string;
  capacity: string;
  belongings: string;
  budget: string;
  operations: string;
  memo: string;
  schedule: { time: string; title: string; note: string }[];
  speakers: { name: string; role: string; topic: string }[];
  sponsors: { name: string; tier: string; status: string }[];
  checklist: { label: string; done: boolean }[];
  links: { label: string; url: string }[];
  contacts: { label: string; value: string }[];
}
interface DemoEventDetails {
  eventId: string;
  data: DemoEventDetailsData;
  version: number;
  updatedAt: string | null;
}
const emptyDetailsData = (): DemoEventDetailsData => ({
  overview: "",
  venue: "",
  access: "",
  capacity: "",
  belongings: "",
  budget: "",
  operations: "",
  memo: "",
  schedule: [],
  speakers: [],
  sponsors: [],
  checklist: [],
  links: [],
  contacts: [],
});
const emptyEventDetails = (eventId: string): DemoEventDetails => ({
  eventId,
  data: emptyDetailsData(),
  version: 0,
  updatedAt: null,
});
// Pre-seeded rich details so the demo shows a fully-populated event ops hub (北陸IT
// カンファレンス). evt_2/evt_3 carry lighter but non-empty details so switching the
// header event visibly swaps content. A PUT overwrites these in-session.
const EVENT_DETAILS: Record<string, DemoEventDetails> = {
  evt_1: {
    eventId: "evt_1",
    version: 4,
    updatedAt: "2026-08-02T10:30:00Z",
    data: {
      overview:
        "北陸最大級の技術カンファレンス。約400名の来場を想定し、基調講演・技術セッション・スポンサーブース・懇親会を1日で運営する。運営コアは20名、当日ボランティア30名。",
      venue: "金沢市文化ホール 大ホール（石川県金沢市高岡町15-1）",
      access:
        "JR金沢駅からバス10分「南町・尾山神社」下車 徒歩3分 / 北陸自動車道 金沢西ICから車15分。専用駐車場なし、近隣コインパーキング利用。",
      capacity: "来場 定員400名（事前申込制）/ 運営コア20名 / 当日ボランティア30名",
      belongings:
        "運営: スタッフパーカー・名札・モバイルバッテリー・筆記用具。登壇者: 発表用PC・HDMI変換アダプタ。来場者: 参加証（QR）。",
      budget:
        "総予算 180万円。会場費60万 / 配信・音響40万 / 懇親会45万 / ノベルティ・印刷20万 / 予備15万。協賛収入で約120万を充当予定。",
      operations:
        "08:00 スタッフ集合・設営 / 09:00 受付開始（QRチェックイン2レーン）/ 09:30 開場 / 10:00 開演 / 12:00 昼休憩（ブース誘導）/ 17:30 本編終了 / 18:00 懇親会 / 20:00 撤収・原状復帰。緊急連絡は運営Slack #当日オペ。",
      memo:
        "・配信はYouTube Live（限定公開）。\n・登壇者控室は301会議室。\n・雨天時は駅からのシャトル増便を検討。\n・アンケートは退場時にQRで回収。",
      schedule: [
        { time: "09:00", title: "受付開始・開場", note: "QRチェックイン2レーン / 誘導3名" },
        { time: "10:00", title: "オープニング・基調講演", note: "大ホール / 登壇: 井上さん" },
        { time: "11:00", title: "技術セッション A/B 並行", note: "A=大ホール B=中会議室" },
        { time: "12:00", title: "昼休憩・スポンサーブース", note: "ホワイエ / 弁当引換" },
        { time: "13:30", title: "LTセッション", note: "公募10本 × 5分" },
        { time: "15:00", title: "パネルディスカッション", note: "テーマ: 北陸のエンジニア採用" },
        { time: "17:00", title: "クロージング・表彰", note: "ベストLT発表" },
        { time: "18:00", title: "懇親会", note: "同ホール ホワイエ / 立食" },
      ],
      speakers: [
        { name: "井上 健太", role: "基調講演 / Speee CTO", topic: "スケールする開発組織の作り方" },
        { name: "大石 美咲", role: "セッションA / SRE", topic: "小さく始める可観測性" },
        { name: "籾井 亮", role: "セッションB / フルスタック", topic: "Cloudflare Workers 実践投入" },
        { name: "興津 直樹", role: "パネル司会", topic: "北陸のエンジニア採用のリアル" },
      ],
      sponsors: [
        { name: "株式会社アルファオメガ", tier: "Gold", status: "契約済" },
        { name: "Speee", tier: "Silver", status: "契約済" },
        { name: "サイボウズ", tier: "Silver", status: "調整中" },
        { name: "地元IT企業有志", tier: "Bronze", status: "打診中" },
      ],
      checklist: [
        { label: "会場本契約・鍵の受け取り", done: true },
        { label: "登壇者への機材アンケート送付", done: true },
        { label: "配信リハーサル（音響・回線）", done: false },
        { label: "弁当・ケータリング最終数量確定", done: false },
        { label: "当日ボランティアのシフト表確定", done: false },
        { label: "ノベルティ・名札の印刷入稿", done: true },
      ],
      links: [
        { label: "公式サイト", url: "https://example.com/hokuriku-it-conf" },
        { label: "運営Driveフォルダ", url: "https://drive.google.com/drive/folders/xxxx" },
        { label: "タイムテーブル（Sheets）", url: "https://docs.google.com/spreadsheets/xxxx" },
        { label: "参加申込フォーム", url: "https://example.com/apply" },
      ],
      contacts: [
        { label: "運営事務局", value: "conf-ops@developershub.jp" },
        { label: "会場担当（当日）", value: "090-0000-0000" },
        { label: "運営Slack", value: "#当日オペ" },
      ],
    },
  },
  evt_2: {
    eventId: "evt_2",
    version: 1,
    updatedAt: "2026-08-10T09:00:00Z",
    data: {
      ...emptyDetailsData(),
      overview: "運営コアの週次定例。進捗共有・課題出し・次アクション決定を行う。",
      venue: "オンライン（Google Meet）",
      operations: "19:00 進捗共有 / 19:20 課題議論 / 19:45 次アクション確認 / 20:00 終了",
      schedule: [
        { time: "19:00", title: "進捗共有", note: "各チームリード" },
        { time: "19:20", title: "課題議論", note: "" },
        { time: "19:45", title: "次アクション確認", note: "担当・期日を明確化" },
      ],
      checklist: [
        { label: "アジェンダを事前共有", done: true },
        { label: "議事録テンプレ準備", done: false },
      ],
      links: [{ label: "議事録", url: "https://docs.google.com/document/xxxx" }],
      contacts: [{ label: "進行", value: "#運営定例" }],
    },
  },
  evt_3: {
    eventId: "evt_3",
    version: 1,
    updatedAt: "2026-08-11T12:00:00Z",
    data: {
      ...emptyDetailsData(),
      overview: "学生向け1日ハッカソン。チーム開発とLT発表を通じて実践力を養う。",
      venue: "DevelopersHub 拠点スペース",
      access: "最寄り駅から徒歩7分。当日は入口で受付。",
      capacity: "参加学生 定員40名 / メンター8名",
      belongings: "ノートPC・充電器・学生証",
      speakers: [{ name: "メンター陣", role: "技術サポート", topic: "各チーム伴走" }],
      checklist: [
        { label: "会場Wi-Fi・電源の確認", done: true },
        { label: "審査基準の共有", done: false },
        { label: "昼食の手配", done: false },
      ],
      links: [{ label: "エントリーフォーム", url: "https://example.com/hackit-entry" }],
      contacts: [{ label: "運営", value: "hackit@developershub.jp" }],
    },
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

// ── notifications ─────────────────────────────────────────────────────────────
const NOTIFICATIONS: notification.InboxItem[] = [
  { id: "ntf_1", type: "task.assigned", title: "タスクが割り当てられました", body: "「登壇者スケジュール確定」があなたに割り当てられました。", readAt: null, createdAt: agoIso(3 * 3_600_000), resourceType: "task", resourceId: "tsk_1" }, // P03: 今日
  { id: "ntf_2", type: "mail.received", title: "新着メール", body: "山田 花子さんからメールが届いています。", readAt: null, createdAt: agoIso(27 * 3_600_000), resourceType: "mail", resourceId: "msg_1" }, // P03: 昨日
  { id: "ntf_3", type: "event.phase_changed", title: "イベントのフェーズが変更されました", body: "「北陸ITカンファレンス 2026」が preparing になりました。", readAt: "2026-08-01T00:00:00Z", createdAt: "2026-08-01T00:00:00Z", resourceType: "event", resourceId: "evt_1" },
];

// Rotating stand-ins for the A04 demo driver (demo-drivers.tsx). Each 30s tick
// unshifts a fresh unread item so the header bell badge count rises (→ pulse) and
// the inbox list stays coherent with `unread-count`.
const DEMO_LIVE_NOTIFICATIONS: Pick<notification.InboxItem, "type" | "title" | "body" | "resourceType" | "resourceId">[] = [
  { type: "task.assigned", title: "タスクが割り当てられました", body: "「受付マニュアル最終確認」があなたに割り当てられました。", resourceType: "task", resourceId: "tsk_1" },
  { type: "mail.received", title: "新着メール", body: "スポンサー担当からメールが届いています。", resourceType: "mail", resourceId: "msg_1" },
  { type: "event.phase_changed", title: "イベントのフェーズが変更されました", body: "「北陸ITカンファレンス 2026」の当日運営情報が更新されました。", resourceType: "event", resourceId: "evt_1" },
];
let demoNotifSeq = 0;

/** A04 (demo only): append one fresh UNREAD notification so the bell count rises. */
export function demoAddNotification(): notification.InboxItem {
  const tpl = DEMO_LIVE_NOTIFICATIONS[demoNotifSeq % DEMO_LIVE_NOTIFICATIONS.length]!;
  demoNotifSeq += 1;
  const item: notification.InboxItem = {
    id: `ntf_demo_${Date.now()}_${demoNotifSeq}`,
    type: tpl.type,
    title: tpl.title,
    body: tpl.body,
    readAt: null,
    createdAt: new Date().toISOString(),
    resourceType: tpl.resourceType,
    resourceId: tpl.resourceId,
  };
  NOTIFICATIONS.unshift(item);
  return item;
}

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
];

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

const MAIL_LIST: mail.MailMessageListItem[] = [
  {
    id: "msg_1", messageId: "<m1@demo>", threadId: "thr_1", from: { email: "hanako@example.com", name: "山田 花子" },
    to: [{ email: "demo@developershub.jp" }], subject: "登壇のご相談", snippet: "カンファレンスでの登壇について相談させてください。",
    receivedAt: "2026-08-02T01:30:00Z", read: false,
  },
  {
    id: "msg_2", messageId: "<m2@demo>", threadId: "thr_2", from: { email: "sponsor@acme.co.jp", name: "ACME株式会社" },
    to: [{ email: "demo@developershub.jp" }], subject: "スポンサー契約書の送付", snippet: "契約書を添付いたします。ご確認ください。",
    receivedAt: "2026-08-01T05:00:00Z", read: false,
  },
  {
    id: "msg_3", messageId: "<m3@demo>", threadId: "thr_3", from: { email: "staff@developershub.jp", name: "運営スタッフ" },
    to: [{ email: "demo@developershub.jp" }], subject: "会場下見の日程", snippet: "来週の下見日程を共有します。",
    receivedAt: "2026-07-30T08:00:00Z", read: true,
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
};

const MAIL_THREAD: Record<string, mail.MailThread> = {
  thr_1: { id: "thr_1", messages: [MAIL_DETAIL.msg_1!] },
  thr_2: { id: "thr_2", messages: [MAIL_DETAIL.msg_2!] },
  thr_3: { id: "thr_3", messages: [MAIL_DETAIL.msg_3!] },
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

// Fixed archive address auto-CC'd on every send (mirrors the mail-gateway MAIL_ARCHIVE_CC
// behavior so the demo/E2E shows the archive copy in the Sent detail's Cc).
const DEMO_ARCHIVE_CC = "archive@developershub.jp";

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

const DEMO_ACCOUNTS: DemoAccount[] = [
  { id: ME_ID, displayName: "デモ 管理者", email: "demo@developershub.jp", permissions: DEMO_PERMISSIONS, inbox: Object.values(MAIL_DETAIL).map((m) => ({ ...m })) },
  { id: "usr_bob", displayName: "佐藤 太郎", email: "taro@developershub.jp", permissions: DEMO_PERMISSIONS, inbox: B_INBOX.map((m) => ({ ...m })) },
  { id: "usr_super", displayName: "監督 (info@)", email: "info@developershub.jp", permissions: OVERSIGHT_PERMISSIONS, inbox: [] },
  { id: "usr_member", displayName: "一般メンバー 花子", email: "hanako@developershub.jp", permissions: MEMBER_ACCOUNT_PERMISSIONS, inbox: [] },
];

/** True when the account holds the mail:read_all oversight permission. */
function isOversight(a: DemoAccount): boolean {
  return a.permissions.includes("mail:read_all");
}

const DEMO_ACCOUNT_STORAGE_KEY = "dub_demo_account";

/** The active demo account (localStorage-selected, default admin). Read per request. */
function currentAccount(): DemoAccount {
  let key: string | null = null;
  try {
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

// ── self profile edit (アカウント設定) ─────────────────────────────────────────
// The signed-in user edits their OWN display name / avatar from 設定(⚙) → アカウント設定.
// The demo persists the edit per-account in localStorage (keyed by account id) so it
// SURVIVES a reload and stays account-scoped (switching demo accounts shows each one's
// own profile) — mirroring the real gateway persisting it server-side. No real backend:
// avatars are self-contained data: URLs, nothing leaves the browser.
const DEMO_PROFILE_STORAGE_PREFIX = "dub_demo_profile_";
interface DemoProfileOverride {
  displayName?: string;
  avatarUrl?: string | null;
}
function profileOverride(id: string): DemoProfileOverride {
  try {
    const raw = globalThis.localStorage?.getItem(DEMO_PROFILE_STORAGE_PREFIX + id);
    return raw ? (JSON.parse(raw) as DemoProfileOverride) : {};
  } catch {
    return {};
  }
}
function saveProfileOverride(id: string, patch: DemoProfileOverride): DemoProfileOverride {
  const next = { ...profileOverride(id), ...patch };
  try {
    globalThis.localStorage?.setItem(DEMO_PROFILE_STORAGE_PREFIX + id, JSON.stringify(next));
  } catch {
    /* storage unavailable — profile edit is best-effort in the demo */
  }
  return next;
}

/** The /me session for the active account (drives RequireAuth + the shell header). The
 *  self-edited display name / avatar (localStorage override) is layered over the seed so
 *  a saved アカウント設定 shows on reload and in the header. */
function currentMe(): gateway.MeResponse {
  const a = currentAccount();
  const ov = profileOverride(a.id);
  return {
    user: {
      id: a.id,
      displayName: ov.displayName ?? a.displayName,
      avatarUrl: ov.avatarUrl ?? null,
      email: a.email,
    },
    orgId: ORG,
    permissions: a.permissions,
    sessionExpiresAt: Date.now() + 60 * 60 * 1000,
  };
}

// ── self 参加届 (participation) edit (アカウント設定 → 参加情報) ────────────────────
// The signed-in user edits the fields they entered on the 参加届. The demo seeds a
// representative submission per account and persists edits per-account in localStorage
// (survives reload, account-scoped) — mirroring member-service storing them server-side.
// Field set mirrors features/participation/profileFields.ts (the single source of truth).
interface DemoSelfParticipation {
  lastName: string | null;
  firstName: string | null;
  lastNameKana: string | null;
  firstNameKana: string | null;
  lastNameRomaji: string | null;
  firstNameRomaji: string | null;
  schoolEmail: string | null;
  gmail: string | null;
  phone: string | null;
  grade: string | null;
  department: string | null;
  desiredActivity: string | null;
  note: string | null;
}
const PARTICIPATION_FIELDS: (keyof DemoSelfParticipation)[] = [
  "lastName", "firstName", "lastNameKana", "firstNameKana", "lastNameRomaji", "firstNameRomaji",
  "schoolEmail", "gmail", "phone", "grade", "department", "desiredActivity", "note",
];
const DEMO_PARTICIPATION_STORAGE_PREFIX = "dub_demo_participation_";

/** A representative seed 参加届 for a demo account (pre-populates the edit form). */
function defaultParticipation(a: DemoAccount): DemoSelfParticipation {
  const parts = a.displayName.split(/\s+/);
  const last = parts[0] ?? a.displayName;
  const first = parts.slice(1).join(" ");
  const localPart = a.email.replace(/@.*/, "");
  return {
    lastName: last,
    firstName: first || null,
    lastNameKana: null,
    firstNameKana: null,
    lastNameRomaji: null,
    firstNameRomaji: null,
    schoolEmail: a.email,
    gmail: `${localPart}@gmail.com`,
    phone: "090-1234-5678",
    grade: "3",
    department: "情報工学科",
    desiredActivity: "both",
    note: "",
  };
}
function participationOverride(id: string): Partial<DemoSelfParticipation> {
  try {
    const raw = globalThis.localStorage?.getItem(DEMO_PARTICIPATION_STORAGE_PREFIX + id);
    return raw ? (JSON.parse(raw) as Partial<DemoSelfParticipation>) : {};
  } catch {
    return {};
  }
}
function currentParticipation(): DemoSelfParticipation {
  const a = currentAccount();
  return { ...defaultParticipation(a), ...participationOverride(a.id) };
}
function saveParticipation(id: string, full: DemoSelfParticipation): void {
  try {
    globalThis.localStorage?.setItem(DEMO_PARTICIPATION_STORAGE_PREFIX + id, JSON.stringify(full));
  } catch {
    /* storage unavailable — participation edit is best-effort in the demo */
  }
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

  // Read/unread state is PERSISTED per message (localStorage) so a mark-unread (or mark-read)
  // survives a reload — mirroring the real gateway clearing / stamping read_at, so the shared
  // demo is a faithful review surface for this slice (not just poll-safe within a session).
  const READ_KEY = "dub_demo_mail_read";
  function readOverrides(): Record<string, boolean> {
    try {
      const raw = globalThis.localStorage?.getItem(READ_KEY);
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  }
  function saveReadOverride(msgId: string, read: boolean): void {
    try {
      const cur = readOverrides();
      cur[msgId] = read;
      globalThis.localStorage?.setItem(READ_KEY, JSON.stringify(cur));
    } catch {
      /* storage unavailable — read-state is best-effort in the demo */
    }
  }

  function inboxOf(id: string): mail.MailMessageDetail[] {
    if (!received[id]) {
      const acct = DEMO_ACCOUNTS.find((a) => a.id === id);
      const overrides = readOverrides();
      received[id] = (acct?.inbox ?? []).map((m) => ({ ...m, ...(m.id in overrides ? { read: overrides[m.id]! } : {}) }));
    }
    return received[id]!;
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

  function handle(method: string, pathname: string, _url: URL, body: unknown): Response | null {
    // attachment download (messages|sent): stream the stored blob as a file.
    {
      const m = /^\/api\/v1\/mail\/(?:messages|sent)\/[^/]+\/attachments\/([^/]+)$/.exec(pathname);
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
    const outbox = sentOf(me.id);
    // Oversight (mail:read_all): the read views aggregate EVERY account's mail; personal
    // accounts stay scoped to their own. `readInbox` / `readSent` are the visible sets for
    // the current viewer. Writes (send / mark-read) still target the account they belong to.
    const oversight = isOversight(me);
    const readInbox: mail.MailMessageDetail[] = oversight ? DEMO_ACCOUNTS.flatMap((a) => inboxOf(a.id)) : inboxOf(me.id);
    const readSent: mail.MailSentDetail[] = oversight ? DEMO_ACCOUNTS.flatMap((a) => sentOf(a.id)) : outbox;

    // received: list / detail / mark-read (read state persists in-session). Scoped to the
    // account, or every account under oversight (mail:read_all).
    if (method === "GET" && pathname === "/api/v1/mail/messages") {
      const items: mail.MailMessageListItem[] = readInbox.map(({ textBody, htmlBody, ...li }) => {
        void textBody;
        void htmlBody;
        return li;
      });
      return json(page(items));
    }
    {
      const m = /^\/api\/v1\/mail\/messages\/([^/]+)$/.exec(pathname);
      if (m && method === "GET") {
        const found = readInbox.find((r) => r.id === decodeURIComponent(m[1]!));
        return found ? json(found) : notFound(`GET ${pathname}`);
      }
    }
    if (method === "POST") {
      const m = /^\/api\/v1\/mail\/messages\/([^/]+)\/read$/.exec(pathname);
      if (m) {
        const found = readInbox.find((r) => r.id === decodeURIComponent(m[1]!));
        if (!found) return notFound(`POST ${pathname}`); // another account's message (no oversight) → 404
        found.read = true;
        saveReadOverride(found.id, true); // survive a reload
        return json({ read: true });
      }
    }
    if (method === "POST") {
      const m = /^\/api\/v1\/mail\/messages\/([^/]+)\/unread$/.exec(pathname);
      if (m) {
        const found = readInbox.find((r) => r.id === decodeURIComponent(m[1]!));
        if (!found) return notFound(`POST ${pathname}`); // another account's message (no oversight) → 404
        // Flip back to unread on the in-memory row and persist the override so it survives a
        // reload, mirroring the gateway clearing read_at.
        found.read = false;
        saveReadOverride(found.id, false);
        return json({ read: false });
      }
    }
    // thread: this account's messages in the thread (every account's under oversight).
    {
      const m = /^\/api\/v1\/mail\/threads\/([^/]+)$/.exec(pathname);
      if (m && method === "GET") {
        const threadId = decodeURIComponent(m[1]!);
        const messages = readInbox.filter((r) => r.threadId === threadId);
        return messages.length > 0 ? json({ id: threadId, messages } satisfies mail.MailThread) : notFound(`GET ${pathname}`);
      }
    }
    // sent: outbox append + list + detail — this account only
    if (method === "POST" && pathname === "/api/v1/mail/outbox") {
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
      const baseCc = req.cc ?? [];
      const alreadyArchived = [...(req.to ?? []), ...baseCc].some((a) => a.email?.trim().toLowerCase() === DEMO_ARCHIVE_CC);
      const cc = alreadyArchived ? baseCc : [...baseCc, { email: DEMO_ARCHIVE_CC }];
      const detail: mail.MailSentDetail = {
        id,
        from: { email: me.email, name: me.displayName },
        to: req.to ?? [],
        ...(cc.length > 0 ? { cc } : {}),
        subject: req.subject ?? "(件名なし)",
        snippet: firstLine(req.textBody ?? ""),
        sentAt,
        provider: "resend",
        providerMessageId,
        status: "sent",
        textBody: req.textBody ?? "",
        ...(req.htmlBody ? { htmlBody: req.htmlBody } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      outbox.unshift(detail);
      saveSent(me.id, outbox);
      const res: mail.SendMailResponse = { messageId: providerMessageId, provider: "resend", acceptedAt: sentAt };
      return json(res);
    }
    if (method === "GET" && pathname === "/api/v1/mail/sent") {
      const items: mail.MailSentListItem[] = readSent.map(({ textBody, htmlBody, ...listItem }) => {
        void textBody;
        void htmlBody;
        return listItem;
      });
      return json(page(items));
    }
    if (method === "GET") {
      const m = /^\/api\/v1\/mail\/sent\/([^/]+)$/.exec(pathname);
      if (m) {
        const found = readSent.find((s) => s.id === decodeURIComponent(m[1]!));
        return found ? json(found) : notFound(`GET ${pathname}`);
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
        const prev = flags.find((f) => f.threadId === threadId) ?? { threadId, starred: false, archived: false, trashed: false };
        const next: mail.MailThreadFlags = {
          threadId,
          starred: patch.starred ?? prev.starred,
          archived: patch.archived ?? prev.archived,
          trashed: patch.trashed ?? prev.trashed,
        };
        saveFlags([...flags.filter((f) => f.threadId !== threadId), next]);
        return json(next);
      }
    }
    return null;
  }

  return { handle };
}

// Thread-flags persistence for the demo (localStorage; survives reload).
const FLAGS_KEY = "dub-demo-mail-flags";
function loadFlags(): mail.MailThreadFlags[] {
  try {
    const raw = globalThis.localStorage?.getItem(FLAGS_KEY);
    return raw ? (JSON.parse(raw) as mail.MailThreadFlags[]) : [];
  } catch {
    return [];
  }
}
function saveFlags(flags: mail.MailThreadFlags[]): void {
  try {
    globalThis.localStorage?.setItem(FLAGS_KEY, JSON.stringify(flags));
  } catch {
    /* ignore */
  }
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

// P03 (demo): a timestamp `ms` before the real "now", so a few seeded rows always
// fall into the recent date sections (今日 / 昨日) regardless of the viewing day.
function agoIso(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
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
  "file:read",
  "file:write",
  "mail:read",
  "mail:send",
  "mail:admin",
  "chat:create",
  "chat:delete",
  "chat:moderate",
  "app:chat:view",
  "app:chat:edit",
  "github:read",
  "notif:send",
];
// member can use chat and delete their OWN messages (削除あり単) — shows the チャット row
// with 削除権限=削除あり in the demo.
const MEMBER_PERMISSIONS: identity.PermissionKey[] = ["identity:read", "event:read", "task:read", "chat:create", "chat:delete", "app:chat:view"];

const SEED_USERS: identity.IdentityUser[] = [
  { id: ME_ID, orgId: ORG, displayName: "デモ 管理者", email: "demo@developershub.jp", githubLogin: "demo", avatarUrl: null, status: "active", roleIds: ["role_admin"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_bob", orgId: ORG, displayName: "佐藤 太郎", email: "taro@developershub.jp", githubLogin: "taro", avatarUrl: null, status: "active", roleIds: ["role_maintainer"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_carol", orgId: ORG, displayName: "鈴木 一郎", email: "ichiro@developershub.jp", githubLogin: null, avatarUrl: null, status: "active", roleIds: ["role_member"], createdAt: isoNow(), updatedAt: isoNow() },
  { id: "usr_dave", orgId: ORG, displayName: "田中 次郎", email: "jiro@developershub.jp", githubLogin: null, avatarUrl: null, status: "invited", roleIds: [], createdAt: isoNow(), updatedAt: isoNow() },
];

const SEED_ROLES: identity.Role[] = [
  { id: "role_admin", orgId: ORG, name: "admin", permissions: DEMO_PERMISSIONS, isSystem: true },
  { id: "role_maintainer", orgId: ORG, name: "maintainer", permissions: MAINTAINER_PERMISSIONS, isSystem: true },
  { id: "role_member", orgId: ORG, name: "member", permissions: MEMBER_PERMISSIONS, isSystem: true },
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
};

// Change-history seed (FE7 変更履歴 tab shows identity.* actions).
const SEED_AUDITS: auditLog.AuditRecord[] = [
  { id: "aud_1", action: "identity.role.assigned", actorId: ME_ID, orgId: ORG, result: "success", resourceType: "user", resourceId: "usr_bob", details: { roleId: "role_maintainer" }, requestId: "req_1", occurredAt: isoNow(), recordedAt: isoNow() },
  { id: "aud_2", action: "identity.role.assigned", actorId: ME_ID, orgId: ORG, result: "success", resourceType: "user", resourceId: "usr_carol", details: { roleId: "role_member" }, requestId: "req_2", occurredAt: isoNow(), recordedAt: isoNow() },
];

// Email Routing (@developershub.jp) seed — managed addresses / forwarding rules.
const EMAIL_DOMAIN = "developershub.jp";
interface DemoEmailAddress {
  id: string;
  localPart: string;
  address: string;
  destination: string | null; // null → routed to the shared Email Worker (no forward)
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
  const roles: identity.Role[] = SEED_ROLES.map((r) => ({ ...r, permissions: [...r.permissions] }));
  const users: identity.IdentityUser[] = SEED_USERS.map((u) => ({ ...u, roleIds: [...u.roleIds] }));
  const assignments: Record<string, DemoRoleAssignment[]> = {};
  for (const [k, v] of Object.entries(SEED_USER_ROLES)) assignments[k] = v.map((a) => ({ ...a }));
  const audits: auditLog.AuditRecord[] = SEED_AUDITS.map((a) => ({ ...a }));
  const emails: DemoEmailAddress[] = SEED_EMAIL_ADDRESSES.map((a) => ({ ...a }));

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
        return json(page(url.searchParams.has("ids") ? summaries() : users));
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
      if (pathname === "/api/v1/identity/roles") return json(page(roles));
      if (pathname === "/api/v1/identity/permissions/catalog") return json(identityValues.PERMISSION_CATALOG);
      if (pathname === "/api/v1/audit/logs") {
        const action = url.searchParams.get("action") ?? "identity.";
        return json(page(audits.filter((a) => a.action.startsWith(action))));
      }
      if (pathname === "/api/v1/mail/status") {
        return json({ service: "mail-gateway", provider: "resend", rateLimit: { active: false, cooldownSec: 60 } });
      }
      if (pathname === "/api/v1/mail/admin/email-routing/addresses") return json(page(emails));
      return null;
    }

    if (method === "POST") {
      if (pathname === "/api/v1/identity/roles") {
        const req = body as { name?: string; permissions?: identity.PermissionKey[] };
        if (!req?.name?.trim()) return problem("VALIDATION_FAILED", "ロール名を入力してください", 400, [{ field: "name", reason: "required" }]);
        if (roles.some((r) => r.name === req.name)) return problem("CONFLICT", "同名のロールが既に存在します", 409);
        const role: identity.Role = { id: rid("role"), orgId: ORG, name: req.name.trim(), permissions: req.permissions ?? [], isSystem: false };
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
        return json(user);
      }
      // Issue a new @developershub.jp address bound to the shared Email Worker.
      // No forward destination is entered — received mail lands in the Dub mail app
      // automatically (mirrors mail-gateway POST /addresses/issue). destination = null.
      if (pathname === "/api/v1/mail/admin/email-routing/addresses/issue") {
        const req = body as { localPart?: string };
        const localPart = req?.localPart?.trim().toLowerCase() ?? "";
        if (!LOCALPART_RE.test(localPart)) return problem("VALIDATION_FAILED", "ローカル部が不正です（英小文字・数字・.\_- のみ）", 400, [{ field: "localPart", reason: "format" }]);
        if (emails.some((a) => a.localPart === localPart)) return problem("CONFLICT", "同名のアドレスが既に存在します", 409);
        const addr: DemoEmailAddress = { id: rid("eml"), localPart, address: `${localPart}@${EMAIL_DOMAIN}`, destination: null, enabled: true, createdAt: new Date().toISOString() };
        emails.push(addr);
        audit("mail.email_routing.issued", "email_address", addr.id, { address: addr.address });
        return json(addr);
      }
      if (pathname === "/api/v1/mail/admin/email-routing/addresses") {
        const req = body as { localPart?: string; destination?: string };
        const localPart = req?.localPart?.trim().toLowerCase() ?? "";
        if (!LOCALPART_RE.test(localPart)) return problem("VALIDATION_FAILED", "ローカル部が不正です（英小文字・数字・.\_- のみ）", 400, [{ field: "localPart", reason: "format" }]);
        if (!EMAIL_RE.test(req?.destination ?? "")) return problem("VALIDATION_FAILED", "転送先のメール形式が不正です", 400, [{ field: "destination", reason: "format" }]);
        if (emails.some((a) => a.localPart === localPart)) return problem("CONFLICT", "同名のアドレスが既に存在します", 409);
        const addr: DemoEmailAddress = { id: rid("eml"), localPart, address: `${localPart}@${EMAIL_DOMAIN}`, destination: req!.destination!, enabled: true, createdAt: new Date().toISOString() };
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
          const req = body as { name?: string; permissions?: identity.PermissionKey[] };
          if (req?.name !== undefined) role.name = req.name;
          if (req?.permissions !== undefined) role.permissions = req.permissions;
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
        const id = seg(/^\/api\/v1\/mail\/admin\/email-routing\/addresses\/([^/]+)$/);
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
        const id = seg(/^\/api\/v1\/mail\/admin\/email-routing\/addresses\/([^/]+)$/);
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

  return { handle };
}

// ── transport helpers ─────────────────────────────────────────────────────────
// ── chat (FE6) ────────────────────────────────────────────────────────────────
// Read-mostly chat seed for the demo transport: a full Slack-style channel set so
// the sidebar renders 全体 / チーム別 / 役割別 channels out of the box. Channel names
// stay romaji for consistency (#7); Japanese topics describe each one. Team channels
// mirror member-service's real 運営チーム (統括/開発/当日進行/スポンサー/会場/集客広報)
// — no invented teams. Channels open to a short seeded conversation (chatSeedMessages,
// P05) that shows consecutive-sender grouping; the demo WS then fabricates arrivals.
interface DemoChatChannel {
  id: string;
  type: "topic" | "event" | "dm";
  name: string;
  topic: string | null;
  eventId: string | null;
  memberCount: number;
}

// P05 (demo): a short seeded conversation so the chat timeline demonstrates the
// existing Slack-style consecutive-sender grouping (2件目以降 hides avatar/name).
// Runs of the same author are spaced <5min so they group; author changes are
// spaced wider. Authors are roster ids (resolve to real names/avatars). ids use
// the "msg_conv_" prefix so they sort BEFORE fabricated "msg_demo_" arrivals
// (upsert orders by id) — seeded history stays above new realtime messages.
const CHAT_SEED_BASE_MS = Date.parse("2026-08-21T09:00:00.000Z");
const CHAT_SEED_SCRIPT: Array<{ author: string; body: string; min: number }> = [
  { author: "usr_bob", body: "会場設営、17時から入れます 🙌", min: 0 },
  { author: "usr_bob", body: "配信機材は僕が持ち込みますね", min: 1 },
  { author: "usr_bob", body: "あと受付テーブルの数だけ最終確認させてください", min: 2 },
  { author: "usr_carol", body: "ありがとうございます。受付は3卓で確定です", min: 5 },
  { author: "usr_dave", body: "登壇者スライド、共有フォルダに上げました！", min: 8 },
  { author: "usr_dave", body: "タイムテーブルの最新版も同じフォルダにあります", min: 9 },
  { author: ME_ID, body: "助かります、確認します 👍", min: 12 },
  { author: ME_ID, body: "スポンサーロゴの掲示位置、あとで図で共有します", min: 13 },
  { author: "usr_bob", body: "了解です！", min: 16 },
  { author: "usr_bob", body: "当日は朝8時に会場集合で大丈夫そうですか？", min: 17 },
  { author: "usr_carol", body: "8時集合でOKです。よろしくお願いします 🙏", min: 20 },
];

/** Build the seeded timeline (ascending by id/time) for a given channel. */
function chatSeedMessages(channelId: string) {
  return CHAT_SEED_SCRIPT.map((m, i) => ({
    id: `msg_conv_${String(i + 1).padStart(2, "0")}`,
    channelId,
    authorId: m.author,
    body: m.body,
    threadRootId: null,
    replyCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    createdAt: new Date(CHAT_SEED_BASE_MS + m.min * 60_000).toISOString(),
    version: 1,
  }));
}

function createChatStore() {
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
  const all = [...overall, ...teamChannels, ...roleChannels, ...eventChannels];

  const toWire = (c: DemoChatChannel) => ({
    id: c.id,
    orgId: ORG,
    type: c.type,
    name: c.name,
    topic: c.topic,
    eventId: c.eventId,
    archived: false,
    memberCount: c.memberCount,
    version: 1,
    createdAt: CH_TS,
    updatedAt: CH_TS,
  });
  const byId = new Map(all.map((c) => [c.id, c]));

  // In-session workspace message-deletion policy (RBAC-configurable). Default = all
  // hard, mirroring production; PATCH persists in-session so the ロール管理 挙動 toggle
  // reflects + saves in the demo. Nothing leaves the browser.
  let delPolicy: chat.MessageDeletionPolicy = { member: "hard", moderator: "hard", protectReacted: false };
  let delVersion = 0;

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    if (pathname === "/api/v1/chat/settings/deletion-policy") {
      if (method === "GET") return json({ policy: { ...delPolicy }, version: delVersion });
      if (method === "PATCH") {
        const req = body as chat.UpdateDeletionPolicyRequest;
        if (req?.policy) {
          delPolicy = { member: req.policy.member, moderator: req.policy.moderator, protectReacted: req.policy.protectReacted };
          delVersion += 1;
        }
        return json({ policy: { ...delPolicy }, version: delVersion });
      }
    }
    if (method === "GET" && pathname === "/api/v1/chat/channels") {
      // Optional ?eventId= filter (contract): event channels for that event only.
      const eventId = url.searchParams.get("eventId");
      const list = eventId ? all.filter((c) => c.eventId === eventId) : all;
      return json(list.map(toWire)); // raw array (not Paginated) per fe6 contract
    }
    if (method === "GET" && pathname === "/api/v1/chat/unread") {
      return json([]); // no unread badges in demo
    }
    {
      const m = /^\/api\/v1\/chat\/channels\/([^/]+)$/.exec(pathname);
      if (m && method === "GET") {
        const c = byId.get(decodeURIComponent(m[1]!));
        if (!c) return notFound(`GET ${pathname}`);
        return json({ channel: toWire(c), membership: { channelId: c.id, userId: ME_ID, role: "member", joinedAt: CH_TS } });
      }
    }
    {
      const m = /^\/api\/v1\/chat\/channels\/([^/]+)\/read$/.exec(pathname);
      if (m && method === "POST") return json(null, 204);
    }
    if (method === "GET" && pathname === "/api/v1/chat/messages") {
      // P05: seed a short conversation (with consecutive same-author runs) so the
      // timeline's Slack-style grouping is visible. Threads open to their root only.
      const channelId = url.searchParams.get("channelId") ?? "chn_general";
      const threadRootId = url.searchParams.get("threadRootId");
      if (threadRootId) return json(page([])); // no seeded thread replies
      return json(page(chatSeedMessages(channelId)));
    }
    {
      // A05 (demo only): a stub WS ticket so useChannelView calls `connect()` on
      // the demo realtime client (DemoChatRealtimeClient), which then fabricates
      // one inbound message every 30s. The ticket is never dialed (no DO).
      const m = /^\/api\/v1\/chat\/channels\/([^/]+)\/ws-ticket$/.exec(pathname);
      if (m && method === "GET") {
        return json({
          ticket: "demo-ws-ticket",
          doUrl: "wss://demo.invalid/do",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        } satisfies chat.WsTicketResponse);
      }
    }
    return null;
  }

  return { handle };
}

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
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

  // ── 送る・受け取る (task_requests + cross-links) ──────────────────────────────
  // Matched BEFORE the generic /tasks/:id + /task-requests/:id GETs so the literal
  // sub-paths (…/accept, /tasks/cross-links) are never shadowed. state はすべて
  // pending 起点。承諾/却下/取消は in-session で確定（reload でサンプルへ戻る）。
  {
    // arrow-less cross-team links (badge 用). Filter by eventId when given.
    if (method === "GET" && pathname === "/api/v1/tasks/cross-links") {
      const ev = url.searchParams.get("eventId");
      const items = ev ? TASK_CROSS_LINKS.filter((l) => l.eventId === ev) : [...TASK_CROSS_LINKS];
      return json({ items } satisfies task.ListTaskCrossLinksResponse);
    }
    // 受信/送信ボックスの一覧（自分がボール＝右 / 相手がボール＝左）。
    if (method === "GET" && pathname === "/api/v1/task-requests") {
      const box = url.searchParams.get("box") ?? "incoming";
      const stateParam = url.searchParams.get("state");
      const wantStates = stateParam ? stateParam.split(",").filter(Boolean) : null;
      const items = TASK_REQUESTS.filter((r) => {
        const boxOk = box === "incoming" ? r.toUserId === ME_ID : r.fromUserId === ME_ID;
        const stateOk = !wantStates || wantStates.includes(r.state);
        return boxOk && stateOk;
      }).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return json(page(items) satisfies task.ListTaskRequestsResponse);
    }
    // 依頼を送る (POST /task-requests): 自分宛=即タスク化 / 他者宛=承認待ちの request。
    if (method === "POST" && pathname === "/api/v1/task-requests") {
      const b = (body ?? {}) as Partial<task.IssueTaskRequestBody>;
      const now = new Date().toISOString();
      const toUserId = String(b.toUserId ?? "");
      if (toUserId && toUserId === ME_ID) {
        const created: task.Task = {
          id: `tsk_req_${++reqSeq}`,
          eventId: (b.eventId ?? null) as string | null,
          title: b.title ?? "無題タスク",
          description: b.description ?? null,
          status: "todo",
          priority: b.priority ?? "medium",
          assigneeId: ME_ID,
          teamId: (b.targetTeamId ?? null) as string | null,
          startAt: (b.dueAt ?? now) as string,
          dueAt: (b.dueAt ?? null) as string | null,
          origin: "internal",
          createdBy: ME_ID,
          version: 1,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        } as task.Task;
        TASKS.unshift(created);
        return json({ kind: "task", task: created } satisfies task.IssueTaskRequestResponse, 201);
      }
      const request: task.TaskRequest = {
        id: `treq_${++reqSeq}`,
        eventId: (b.eventId ?? null) as string | null,
        fromUserId: ME_ID,
        toUserId: (toUserId || "usr_bob") as string,
        fromTeamId: null,
        toTeamId: (b.targetTeamId ?? null) as string | null,
        title: b.title ?? "無題の依頼",
        description: b.description ?? null,
        priority: b.priority ?? "medium",
        dueAt: (b.dueAt ?? null) as string | null,
        sourceTaskId: null,
        state: "pending",
        declineReason: null,
        createdTaskId: null,
        createdAt: now,
        decidedAt: null,
        updatedAt: now,
        version: 1,
      };
      TASK_REQUESTS.push(request);
      return json({ kind: "request", request } satisfies task.IssueTaskRequestResponse, 201);
    }
    // 承諾: 受け負ったタスクを生成し、cross-link を張り、request を accepted に。
    const acceptId = seg(/^\/api\/v1\/task-requests\/([^/]+)\/accept$/);
    if (acceptId && method === "POST") {
      const idx = TASK_REQUESTS.findIndex((r) => r.id === acceptId);
      if (idx < 0) return notFound(`POST ${pathname}`);
      const r = TASK_REQUESTS[idx]!;
      const now = new Date().toISOString();
      const createdTask: task.Task = {
        id: `tsk_recv_${++reqSeq}`,
        eventId: r.eventId ?? null,
        title: r.title,
        description: r.description,
        status: "todo",
        priority: r.priority,
        assigneeId: r.toUserId,
        teamId: r.toTeamId ?? null,
        startAt: now,
        dueAt: r.dueAt,
        origin: "internal",
        createdBy: r.fromUserId,
        version: 1,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      } as task.Task;
      TASKS.unshift(createdTask);
      const crossLink: task.TaskCrossLink = {
        id: `txl_${++reqSeq}`,
        requestId: r.id,
        requesterTaskId: (r.sourceTaskId ?? `tsk_src_${reqSeq}`) as string,
        requesteeTaskId: createdTask.id,
        eventId: r.eventId ?? null,
        createdAt: now,
      };
      TASK_CROSS_LINKS.push(crossLink);
      const updated: task.TaskRequest = { ...r, state: "accepted", createdTaskId: createdTask.id, decidedAt: now, updatedAt: now, version: r.version + 1 };
      TASK_REQUESTS[idx] = updated;
      return json({ request: updated, createdTask, crossLink } satisfies task.AcceptTaskRequestResponse);
    }
    // 却下 / 取消: request を decided 状態へ（一覧の pending から外れる）。
    const declineId = seg(/^\/api\/v1\/task-requests\/([^/]+)\/decline$/);
    const cancelId = seg(/^\/api\/v1\/task-requests\/([^/]+)\/cancel$/);
    const decide = (id: string, next: task.TaskRequestState): Response => {
      const idx = TASK_REQUESTS.findIndex((r) => r.id === id);
      if (idx < 0) return notFound(`POST ${pathname}`);
      const r = TASK_REQUESTS[idx]!;
      const now = new Date().toISOString();
      const updated: task.TaskRequest = { ...r, state: next, decidedAt: now, updatedAt: now, version: r.version + 1 };
      TASK_REQUESTS[idx] = updated;
      return json(updated);
    };
    if (declineId && method === "POST") return decide(declineId, "declined");
    if (cancelId && method === "POST") return decide(cancelId, "cancelled");
    // 単一取得。
    const trId = seg(/^\/api\/v1\/task-requests\/([^/]+)$/);
    if (trId && method === "GET") {
      const r = TASK_REQUESTS.find((x) => x.id === trId);
      return r ? json(r) : notFound(`GET ${pathname}`);
    }
  }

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

  // Task dependencies (先行タスク＝依存) full replace — mutate the event's gantt deps so the
  // arrow renders immediately after save (cross-scope deps / ADR-0006). Wire shape reply.
  if (method === "PUT") {
    const depId = seg(/^\/api\/v1\/tasks\/([^/]+)\/dependencies$/);
    if (depId) {
      const t = TASKS.find((x) => x.id === depId);
      if (!t) return notFound(`PUT ${pathname}`);
      const b = (body ?? {}) as Partial<task.ReplaceDependenciesRequest>;
      const deps = Array.isArray(b.dependsOnIds) ? b.dependsOnIds : [];
      const ev = String(t.eventId ?? "evt_1");
      const dto = GANTT[ev];
      if (dto) {
        dto.dependencies = dto.dependencies
          .filter((d) => d.toTaskId !== depId)
          .concat(deps.map((from) => ({ id: `${from}->${depId}`, fromTaskId: from, toTaskId: depId, type: "FS", lagDays: 0 })));
      }
      t.version += 1;
      return json({ taskId: depId, dependsOnIds: [...deps] });
    }
  }

  // Task attachments (task_attachments): list / add / delete. File bodies are self-contained
  // data: URLs (kind=file); external links are kind=url. Persisted in-session.
  {
    const attId = seg(/^\/api\/v1\/tasks\/([^/]+)\/attachments$/);
    if (attId && method === "GET") return json({ items: TASK_ATTACHMENTS[attId] ?? [] });
    if (attId && method === "POST") {
      const b = (body ?? {}) as Partial<task.CreateTaskAttachmentRequest>;
      const att: task.TaskAttachment = {
        id: `att_demo_${++attSeq}`,
        taskId: attId,
        kind: b.kind === "url" ? "url" : "file",
        name: b.name ?? "添付",
        url: b.url ?? "",
        fileId: (b.fileId ?? null) as task.TaskAttachment["fileId"],
        mimeType: b.mimeType ?? null,
        sizeBytes: b.sizeBytes ?? null,
        createdBy: ME_ID,
        createdAt: new Date().toISOString(),
      };
      (TASK_ATTACHMENTS[attId] ??= []).push(att);
      return json(att, 201);
    }
    const delMatch = /^\/api\/v1\/tasks\/([^/]+)\/attachments\/([^/]+)$/.exec(pathname);
    if (delMatch && method === "DELETE") {
      const tid = decodeURIComponent(delMatch[1]!);
      const aid = decodeURIComponent(delMatch[2]!);
      TASK_ATTACHMENTS[tid] = (TASK_ATTACHMENTS[tid] ?? []).filter((a) => a.id !== aid);
      return json(null, 204);
    }
  }

  // Issue (create) a task — マイタスク「タスクを発行」(POST /tasks). Adds to the task store
  // AND, when linked to an event that has a gantt, appends a gantt row so 発行→ガント同期 が
  // その場で見える (③). createdBy = デモ管理者 so the 依頼 lens shows it.
  if (method === "POST" && pathname === "/api/v1/tasks") {
    const bd = (body ?? {}) as Partial<task.CreateTaskRequest>;
    const id = `tsk_demo_${++attSeq}`;
    const now = new Date().toISOString();
    const evId = (bd.eventId ?? null) as string | null;
    const created: task.Task = {
      id,
      eventId: evId,
      title: bd.title ?? "無題タスク",
      description: bd.description ?? null,
      status: "todo",
      priority: bd.priority ?? "medium",
      assigneeId: bd.assigneeId ?? null,
      teamId: bd.teamId ?? null,
      startAt: bd.dueAt ?? now,
      dueAt: bd.dueAt ?? now,
      origin: "internal",
      createdBy: ME_ID,
      version: 1,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    } as task.Task;
    TASKS.unshift(created);
    if (evId && GANTT[evId]) {
      GANTT[evId].rows.push({
        taskId: id,
        title: created.title,
        startsAt: created.startAt ?? now,
        endsAt: created.dueAt ?? now,
        progressPercent: 0,
        assigneeId: created.assigneeId,
        teamId: created.teamId ?? null,
      } as gantt.GanttRow);
    }
    return json(created, 201);
  }

  // Event detail store (イベント詳細ハブ): GET returns the free-form store (defaults until
  // saved), PUT persists it (LWW version bump). "何でも貯める" per-event notes.
  {
    const evId = seg(/^\/api\/v1\/events\/([^/]+)\/details$/);
    if (evId && method === "GET") return json(EVENT_DETAILS[evId] ?? emptyEventDetails(evId));
    if (evId && method === "PUT") {
      const b = (body ?? {}) as { data?: DemoEventDetailsData; version?: number };
      const cur = EVENT_DETAILS[evId] ?? emptyEventDetails(evId);
      const next: DemoEventDetails = {
        eventId: evId,
        data: b.data ?? cur.data,
        version: cur.version + 1,
        updatedAt: new Date().toISOString(),
      };
      EVENT_DETAILS[evId] = next;
      return json(next);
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
      const id = seg(/^\/api\/v1\/events\/([^/]+)$/);
      if (id) return EVENT_DETAIL[id] ? json(EVENT_DETAIL[id]) : notFound(`GET ${pathname}`);
    }
    // tasks
    if (pathname === "/api/v1/tasks") return json(page(TASKS));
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
    // mail read + send are served by the stateful mail store (createMailStore).
    if (pathname === "/api/v1/notifications/inbox/read-all") {
      const now = new Date().toISOString();
      for (const n of NOTIFICATIONS) if (n.readAt === null) n.readAt = now;
      return json(null, 204);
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
    if (pathname === "/api/v1/notifications/preferences") return json(null, 204);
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
      const id = seg(/^\/api\/v1\/tasks\/([^/]+)$/);
      if (id) {
        const t = TASKS.find((x) => x.id === id);
        if (!t) return notFound(`PATCH ${pathname}`);
        const b = (body ?? {}) as Partial<task.UpdateTaskRequest>;
        if (b.title !== undefined) t.title = b.title;
        if (b.description !== undefined) t.description = b.description ?? null;
        if (b.status !== undefined) t.status = b.status;
        if (b.priority !== undefined) t.priority = b.priority;
        if (b.assigneeId !== undefined) t.assigneeId = b.assigneeId;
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
    role_maintainer: ["taro@developershub.jp", "araki@developershub.jp", "ikeda@developershub.jp"],
    // The last address has no Google account AND is invalid: the fan-out applies the
    // others and reports this one as skipped, instead of failing the whole role.
    role_member: ["ichiro@developershub.jp", "jiro@developershub.jp", "ghost-no-account@example.invalid"],
  };
  // Addresses that have no backing Google account → shareable only via an invite
  // (pending). Mirrors real Email-Routing aliases like info@/admin@developershub.jp.
  const NO_GOOGLE_ACCOUNT = new Set(["info@developershub.jp", "admin@developershub.jp"]);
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
  const fanOut = (f: DemoDriveFile, g: DemoRoleGrant): FanResult => {
    const emails = roleMembers[g.roleId] ?? [];
    const skipped: { email: string; reason: string }[] = [];
    const invited: { email: string }[] = [];
    let applied = 0;
    for (const email of emails) {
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
    g.appliedCount = applied;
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

  function handle(method: string, pathname: string, url: URL, body: unknown): Response | null {
    // ── role-based grants (matched before the generic file routes) ─────────────
    if (method === "GET" && pathname === "/api/v1/driveshare/role-grants") {
      return json({ items: roleGrants.map((g) => grantView(g)) });
    }
    const reapplyMatch = /^\/api\/v1\/driveshare\/files\/([^/]+)\/role-grants\/([^/]+)\/reapply$/.exec(pathname);
    if (reapplyMatch && method === "POST") {
      const f = byId.get(reapplyMatch[1]!);
      const g = roleGrants.find((x) => x.fileId === reapplyMatch[1]! && x.roleId === decodeURIComponent(reapplyMatch[2]!));
      if (!f || !g) return notFound(`${method} ${pathname}`);
      clearFan(f, g);
      const result = fanOut(f, g);
      return json(grantView(g, result));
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
  /** 2-letter uppercase task-ID prefix code (統括⇒TK, 法務会計⇒HK, …). Carried through
   *  /api/v1/members/teams so the gantt switcher/legend can show it beside the name
   *  and task IDs derive their prefix from the owning team (#368). */
  code: string | null;
  description: string | null;
}
interface DemoMember {
  id: string;
  orgId: string;
  name: string;
  roleTitle: string | null;
  status: "added" | "invited" | "considering" | "declined";
  teamIds: string[];
  department: string | null;
  grade: string | null;
  identityUserId: string | null;
  contact: string | null;
  schoolEmail: string | null;
  gmail: string | null;
  lastName: string | null;
  firstName: string | null;
  lastNameKana: string | null;
  firstNameKana: string | null;
  lastNameRomaji: string | null;
  firstNameRomaji: string | null;
  phone: string | null;
  note: string | null;
  sortOrder: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

function createMembersStore() {
  let seq = 100;
  const nid = (p: string): string => `${p}_demo_${++seq}`;
  // 正式分類（#363/#368）= 統括 / 法務会計 / 会場 / 当日進行 / スポンサー / 集客広報 /
  // デザイン / 法人メンバー の8チーム。key/color/code は fe4 の CANONICAL_TEAMS
  // (apps/fe4-task-gantt/src/domain/team-code.ts) に合わせてある（値で単一定義に寄せる）。
  // id は既存のタスク/メンバー参照(team_hq/team_dev/…)を壊さないよう据え置き、旧「開発」は
  // 正式分類の「デザイン」へ改称（色 #0d9488 は元から canonical デザイン色）。「法務会計」
  // (旧「会計」を改称) と「法人メンバー」を新規追加して demo に出す。
  const teams: DemoTeam[] = [
    { id: "team_hq", key: "toukatsu", name: "統括チーム", color: "#1e3a5f", code: "TK", description: "全体統括・意思決定・進行統制" },
    { id: "team_kaikei", key: "houmukaikei", name: "法務会計チーム", color: "#7c3aed", code: "HK", description: "法人・法務・予算・会計運用" },
    { id: "team_venue", key: "kaijou", name: "会場チーム", color: "#16a34a", code: "KJ", description: "会場・設営・ネットワーク／配信" },
    { id: "team_ops", key: "toujitsu", name: "当日進行チーム", color: "#2563eb", code: "TS", description: "進行管理・当日運営・定例運営" },
    { id: "team_sponsor", key: "sponsor", name: "スポンサーチーム", color: "#ea580c", code: "SP", description: "協賛打診・契約" },
    { id: "team_pr", key: "shukkyaku", name: "集客広報チーム", color: "#db2777", code: "SK", description: "LP・SNS・広報／集客" },
    { id: "team_dev", key: "design", name: "デザインチーム", color: "#0d9488", code: "DS", description: "ブランド・制作物・UIデザイン" },
    { id: "team_houjin", key: "houjin", name: "法人メンバー", color: "#6366f1", code: "HJ", description: "法人メンバー" },
  ];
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
  ): DemoMember => ({
    id, orgId: ORG, name, roleTitle, status, teamIds, department, grade, identityUserId, contact, schoolEmail: null, gmail: null, lastName: null, firstName: null, lastNameKana: null, firstNameKana: null, lastNameRomaji: null, firstNameRomaji: null, phone: null, note: null, sortOrder: (i + 1) * 1024, version: 1, createdAt: isoNow(), updatedAt: isoNow(),
  });
  const members: DemoMember[] = [
    // 統括 — 高岡 is already linked to the admin login account (demonstrates #1/#2).
    mk("member_1", "高岡 己太朗", "実行委員長", "added", ["team_hq"], 0, "kota@developershub.jp", "情報工学科", "3年", ME_ID),
    mk("member_h2", "黒川", "統括メンバー", "added", ["team_hq"], 1, null, "情報工学科", "3年"),
    mk("member_h3", "金井", "統括メンバー", "added", ["team_hq"], 2, null, "電気電子工学科", "2年"),
    // デザイン（旧「開発」を正式分類へ改称）
    mk("member_d1", "荒木", "オーガナイザー", "added", ["team_dev"], 3, null, "情報工学科", "M1"),
    mk("member_d2", "阿閉", "リーダー", "added", ["team_dev"], 4, null, "情報工学科", "3年"),
    mk("member_d3", "池田", "メンバー", "added", ["team_dev"], 5, null, "情報工学科", "1年"),
    // 当日進行
    mk("member_o1", "久米", "オーガナイザー", "added", ["team_ops"], 6, null, "機械工学科", "3年"),
    mk("member_o2", "中村", "リーダー", "added", ["team_ops"], 7, null, "経営情報学科", "2年"),
    // スポンサー
    mk("member_s1", "吉岡", "オーガナイザー", "added", ["team_sponsor"], 8, null, "経営情報学科", "3年"),
    mk("member_s2", "前", "リーダー", "added", ["team_sponsor"], 9, null, "情報工学科", "2年"),
    mk("member_s3", "松島", "メンバー", "invited", ["team_sponsor"], 10, null, "電気電子工学科", "1年"),
    // 会場
    mk("member_v1", "清水", "オーガナイザー", "added", ["team_venue"], 11, null, "建築学科", "3年"),
    mk("member_2", "佐藤 花子", "会場リーダー", "added", ["team_venue"], 12, null, "建築学科", "2年"),
    // 集客広報
    mk("member_e1", "白木", "オーガナイザー", "added", ["team_pr"], 13, null, "メディア情報学科", "3年"),
    mk("member_e2", "石井", "リーダー", "added", ["team_pr"], 14, null, "メディア情報学科", "2年"),
    mk("member_3", "鈴木 一郎", "広報担当", "invited", ["team_pr"], 15, "ichiro@example.com", "メディア情報学科", "1年"),
    // 法務会計（旧「会計」を正式分類へ改称して新規に demo へ）
    mk("member_k1", "早川", "会計・法務担当", "added", ["team_kaikei"], 16, null, "経営情報学科", "3年"),
    mk("member_k2", "森田", "会計メンバー", "added", ["team_kaikei"], 17, null, "経営情報学科", "2年"),
    // 法人メンバー（正式分類の 法人チーム）
    mk("member_hj1", "森", "法人担当", "added", ["team_houjin"], 18, null, "経営情報学科", "M1"),
    mk("member_hj2", "大西", "法人メンバー", "added", ["team_houjin"], 19, null, "情報工学科", "3年"),
    mk("member_5", "山田 三郎", "デザイン", "declined", [], 20),
    // チーム未割り当て(未所属)のメンバー — 「未所属」を擬似チームにせず控えめに扱うUIの確認用。
    mk("member_6", "田村 未", "メンバー", "invited", [], 21, null, "情報工学科", "1年"),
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
      schoolEmail: "kurokawa@school.ac.jp", gmail: "kurokawa.dev@gmail.com", desiredTeamId: "team_hq",
      desiredActivity: "both", note: "統括の手伝いをしたいです。", status: "submitted",
      matchKind: "linked_existing", reviewState: "added", undoSnapshot: null, canUnlink: false, submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
    {
      // 未処理・招待中に該当なし → 「追加する」で新規追加フローを確認できる。
      id: "part_seed_2", orgId: ORG, memberId: null, name: "田中 実", normalizedName: "田中実",
      lastName: "田中", firstName: "実", nameKana: "たなか みのる", lastNameKana: "たなか", firstNameKana: "みのる",
      nameRomaji: "Tanaka Minoru", lastNameRomaji: "Tanaka", firstNameRomaji: "Minoru",
      grade: "2", department: "電気電子工学科", contact: "tanaka@school.ac.jp", phone: "080-3333-4444",
      schoolEmail: "tanaka@school.ac.jp", gmail: "tanaka.minoru@gmail.com", desiredTeamId: "team_pr",
      desiredActivity: "event", note: null, status: "submitted",
      matchKind: "created_new", reviewState: "pending", undoSnapshot: null, canUnlink: false, submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
    {
      // 未処理・招待中の「田村 未」(member_6) と氏名一致 → 「追加する」で候補提示→結合(link)を確認できる。
      id: "part_seed_3", orgId: ORG, memberId: null, name: "田村 未", normalizedName: "田村未",
      lastName: "田村", firstName: "未", nameKana: "たむら み", lastNameKana: "たむら", firstNameKana: "み",
      nameRomaji: "Tamura Mi", lastNameRomaji: "Tamura", firstNameRomaji: "Mi",
      grade: "1", department: "情報工学科", contact: "tamura@school.ac.jp", phone: "070-5555-6666",
      schoolEmail: "tamura@school.ac.jp", gmail: "tamura.mi@gmail.com", desiredTeamId: "team_pr",
      desiredActivity: "dev", note: "招待いただいた者です。", status: "submitted",
      matchKind: "created_new", reviewState: "pending", undoSnapshot: null, canUnlink: false, submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
    {
      // 未処理・招待中「鈴木 一郎」(member_3) の漢字違い「一朗」＋別メール → 自動一致には出ない。
      // 「名簿から手動で紐付け」で検索→選択→link を確認できるユースケース。
      id: "part_seed_4", orgId: ORG, memberId: null, name: "鈴木 一朗", normalizedName: "鈴木一朗",
      lastName: "鈴木", firstName: "一朗", nameKana: "すずき いちろう", lastNameKana: "すずき", firstNameKana: "いちろう",
      nameRomaji: "Suzuki Ichiro", lastNameRomaji: "Suzuki", firstNameRomaji: "Ichiro",
      grade: "1", department: "メディア情報学科", contact: "suzuki.i@school.ac.jp", phone: "070-7777-8888",
      schoolEmail: "suzuki.i@school.ac.jp", gmail: "suzuki.ichiro@gmail.com", desiredTeamId: "team_pr",
      desiredActivity: "event", note: "広報を手伝いたいです。", status: "submitted",
      matchKind: "created_new", reviewState: "pending", undoSnapshot: null, canUnlink: false, submittedBy: ME_ID, submittedAt: isoNow(), createdAt: isoNow(), updatedAt: isoNow(),
    },
  ];

  const overview = () => json({ teams: teams.map((t) => ({ ...t })), members: members.map((m) => ({ ...m, teamIds: [...m.teamIds] })) });

  // Serialize a 参加届 for the wire: drop the internal取消スナップショット, keep canUnlink.
  const pubPart = (p: any): any => {
    const { undoSnapshot: _drop, ...rest } = p;
    return { ...rest, canUnlink: !!p.canUnlink };
  };

  const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  function handle(method: string, pathname: string, _url: URL, body: any): Response | null {
    if (method === "GET" && pathname === "/api/v1/members/overview") return overview();
    // canonical team list other apps read
    if (method === "GET" && pathname === "/api/v1/members/teams") return json({ teams: teams.map((t) => ({ ...t })) });

    // teams
    if (method === "POST" && pathname === "/api/v1/members/teams") {
      const name = String(body?.name ?? "");
      const t: DemoTeam = { id: nid("team"), key: slug(body?.key ?? name) || `team-${teams.length + 1}`, name, color: body?.color ?? null, code: body?.code ?? null, description: body?.description ?? null };
      teams.push(t);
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
        return json({ ok: true });
      }
    }

    // people
    if (method === "POST" && pathname === "/api/v1/members/people") {
      const mem: DemoMember = {
        id: nid("member"), orgId: ORG, name: String(body?.name ?? ""), roleTitle: body?.roleTitle ?? null,
        status: body?.status ?? "considering", teamIds: Array.isArray(body?.teamIds) ? [...body.teamIds] : [],
        department: body?.department ?? null, grade: body?.grade ?? null,
        identityUserId: null,
        contact: body?.contact ?? null, schoolEmail: null, gmail: null,
        lastName: null, firstName: null, lastNameKana: null, firstNameKana: null, lastNameRomaji: null, firstNameRomaji: null, phone: null, note: body?.note ?? null,
        sortOrder: (members.length + 1) * 1024, version: 1,
        createdAt: isoNow(), updatedAt: isoNow(),
      };
      members.push(mem);
      return json(mem, 201);
    }
    // reverse lookup: member linked to an identity user (offboarding fan-out, #1/#2).
    m = /^\/api\/v1\/members\/people\/by-identity\/([^/]+)$/.exec(pathname);
    if (m && method === "GET") {
      const iid = decodeURIComponent(m[1]!);
      const mem = members.find((x) => x.identityUserId === iid);
      return json({ member: mem ? { ...mem, teamIds: [...mem.teamIds] } : null });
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
    m = /^\/api\/v1\/members\/people\/([^/]+)$/.exec(pathname);
    if (m) {
      const mem = members.find((x) => x.id === decodeURIComponent(m![1]!));
      if (!mem) return notFound(`${method} ${pathname}`);
      if (method === "PATCH") {
        if (typeof body?.version === "number" && body.version !== mem.version) {
          const err: ErrorResponse = { error: { code: "MEMBER_VERSION_CONFLICT", message: "version conflict", retryable: false } };
          return json(err, 409);
        }
        if (body?.name !== undefined) mem.name = String(body.name);
        if (body?.roleTitle !== undefined) mem.roleTitle = body.roleTitle ?? null;
        if (body?.status !== undefined) mem.status = body.status;
        if (body?.teamIds !== undefined) mem.teamIds = Array.isArray(body.teamIds) ? [...body.teamIds] : [];
        if (body?.department !== undefined) mem.department = body.department ?? null;
        if (body?.grade !== undefined) mem.grade = body.grade ?? null;
        if (body?.identityUserId !== undefined) mem.identityUserId = body.identityUserId ?? null;
        if (body?.contact !== undefined) mem.contact = body.contact ?? null;
        if (body?.note !== undefined) mem.note = body.note ?? null;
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
      const lastName: string | null = body?.lastName ?? null;
      const firstName: string | null = body?.firstName ?? null;
      const lastNameKana: string | null = body?.lastNameKana ?? null;
      const firstNameKana: string | null = body?.firstNameKana ?? null;
      const lastNameRomaji: string | null = body?.lastNameRomaji ?? null;
      const firstNameRomaji: string | null = body?.firstNameRomaji ?? null;
      const name = (compose(lastName, firstName) || String(body?.name ?? "")).trim();
      const nameKana: string | null = compose(lastNameKana, firstNameKana) || body?.nameKana || null;
      const nameRomaji: string | null = compose(lastNameRomaji, firstNameRomaji) || body?.nameRomaji || null;
      const target = norm(name);
      const existing = participations.find((p) => p.normalizedName === target);
      const participation = {
        id: existing?.id ?? nid("part"), orgId: ORG, memberId: existing?.memberId ?? null, name, normalizedName: target,
        lastName, firstName, nameKana, lastNameKana, firstNameKana,
        nameRomaji, lastNameRomaji, firstNameRomaji,
        grade: body?.grade ?? null, department: body?.department ?? null,
        contact: body?.contact ?? null, phone: body?.phone ?? null,
        schoolEmail: String(body?.schoolEmail ?? ""), gmail: String(body?.gmail ?? ""),
        desiredTeamId: body?.desiredTeamId ?? null, desiredActivity: body?.desiredActivity ?? null, note: body?.note ?? null,
        status: "submitted", matchKind: existing?.matchKind ?? "created_new", reviewState: existing?.reviewState ?? "pending",
        undoSnapshot: existing?.undoSnapshot ?? null, canUnlink: existing?.canUnlink ?? false,
        submittedBy: ME_ID, submittedAt: isoNow(), createdAt: existing?.createdAt ?? isoNow(), updatedAt: isoNow(),
      };
      if (existing) participations[participations.indexOf(existing)] = participation;
      else participations.unshift(participation);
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
      if (!hasName || !emailRe.test(school) || !emailRe.test(gm)) {
        const err: ErrorResponse = { error: { code: "VALIDATION_FAILED", message: "invalid", retryable: false } };
        return json(err, 400);
      }
      recordParticipation();
      return json({ accepted: true }, 200);
    }

    // Authenticated submit (back-compat): participation echo, member は反映前なので null。
    if (method === "POST" && pathname === "/api/v1/members/participation") {
      const { participation } = recordParticipation();
      return json({ participation: pubPart(participation), member: null, matchKind: participation.matchKind }, 201);
    }

    // 運営専用の回答一覧 (identity:read はデモでは全許可)。最新順で返す。
    if (method === "GET" && pathname === "/api/v1/members/participation") {
      return json({ participations: participations.map(pubPart) });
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

    // 反映確定 (link/create/skip) — roster を書き換え、組織図に重複なく反映する。
    const resMatch = pathname.match(/^\/api\/v1\/members\/participation\/([^/]+)\/resolve$/);
    if (method === "POST" && resMatch) {
      const p = participations.find((x) => x.id === decodeURIComponent(resMatch[1]!));
      if (!p) return json({ error: { code: "MEMBER_PARTICIPATION_NOT_FOUND", message: "not found", retryable: false } }, 404);
      const action = body?.action;
      if (action === "skip") {
        p.reviewState = "skipped"; p.memberId = null; p.updatedAt = isoNow();
        return json({ participation: pubPart(p), member: null });
      }
      if (action === "link") {
        const mem = members.find((m) => m.id === body?.memberId);
        if (!mem) return json({ error: { code: "MEMBER_NOT_FOUND", message: "not found", retryable: false } }, 404);
        // 二重紐付け防止: 同一メンバーが別の参加届に反映済みなら 409。
        const clash = participations.find((o) => o.id !== p.id && o.memberId === mem.id && o.reviewState === "added");
        if (clash) return json({ error: { code: "MEMBER_PARTICIPATION_ALREADY_LINKED", message: "already linked", retryable: false } }, 409);
        // 取消(unlink)のため、マージ前のメンバー行(所属チーム含む)＋参加届の元状態を控える。
        const snapshot = {
          action: "link",
          member: { ...mem, teamIds: [...mem.teamIds] },
          prev: { memberId: p.memberId, reviewState: p.reviewState, matchKind: p.matchKind },
        };
        if (mem.status === "invited" || mem.status === "considering") mem.status = "added";
        if (p.desiredTeamId && !mem.teamIds.includes(p.desiredTeamId)) mem.teamIds.push(p.desiredTeamId);
        // 非破壊マージ: 空欄のみ補完 (既存優先)。参加届の全項目で名簿情報を充実させる。
        if (mem.contact === null) mem.contact = p.schoolEmail;
        if (mem.schoolEmail === null && p.schoolEmail) mem.schoolEmail = p.schoolEmail;
        if (mem.gmail === null && p.gmail) mem.gmail = p.gmail;
        if (mem.department === null && p.department) mem.department = p.department;
        if (mem.grade === null && p.grade) mem.grade = p.grade;
        if (mem.phone === null && p.phone) mem.phone = p.phone;
        if (mem.lastName === null && p.lastName) mem.lastName = p.lastName;
        if (mem.firstName === null && p.firstName) mem.firstName = p.firstName;
        if (mem.lastNameKana === null && p.lastNameKana) mem.lastNameKana = p.lastNameKana;
        if (mem.firstNameKana === null && p.firstNameKana) mem.firstNameKana = p.firstNameKana;
        if (mem.lastNameRomaji === null && p.lastNameRomaji) mem.lastNameRomaji = p.lastNameRomaji;
        if (mem.firstNameRomaji === null && p.firstNameRomaji) mem.firstNameRomaji = p.firstNameRomaji;
        if (mem.note === null && p.note) mem.note = p.note;
        mem.version += 1; mem.updatedAt = isoNow();
        p.memberId = mem.id; p.matchKind = "linked_existing"; p.reviewState = "added";
        p.undoSnapshot = snapshot; p.canUnlink = true; p.updatedAt = isoNow();
        return json({ participation: pubPart(p), member: { ...mem, teamIds: [...mem.teamIds] } });
      }
      if (action === "create") {
        const created: DemoMember = {
          id: nid("member"), orgId: ORG, name: p.name, roleTitle: null, status: "added", identityUserId: null,
          department: p.department, grade: p.grade, teamIds: p.desiredTeamId ? [p.desiredTeamId] : [],
          contact: p.contact ?? p.schoolEmail, schoolEmail: p.schoolEmail || null, gmail: p.gmail || null,
          lastName: p.lastName, firstName: p.firstName, lastNameKana: p.lastNameKana, firstNameKana: p.firstNameKana,
          lastNameRomaji: p.lastNameRomaji, firstNameRomaji: p.firstNameRomaji, phone: p.phone, note: p.note,
          sortOrder: (members.length + 1) * 1024, version: 1, createdAt: isoNow(), updatedAt: isoNow(),
        };
        members.push(created);
        p.memberId = created.id; p.matchKind = "created_new"; p.reviewState = "added";
        // 取消(unlink)で作成したメンバーを撤去できるよう控える。
        p.undoSnapshot = { action: "create", createdMemberId: created.id, prev: { memberId: null, reviewState: "pending", matchKind: p.matchKind } };
        p.canUnlink = true; p.updatedAt = isoNow();
        return json({ participation: pubPart(p), member: { ...created, teamIds: [...created.teamIds] } });
      }
      // 紐付け(link/create)取消 — 紐付け前へ厳密復元 (結合で足した情報も撤回)。
      if (action === "unlink") {
        if (p.reviewState !== "added" || !p.undoSnapshot) {
          return json({ error: { code: "MEMBER_PARTICIPATION_NOT_UNLINKABLE", message: "no reversible link", retryable: false } }, 409);
        }
        const snap = p.undoSnapshot;
        let restored: DemoMember | null = null;
        if (snap.action === "link" && snap.member) {
          const mem = members.find((m) => m.id === snap.member.id);
          if (mem) {
            const nextVersion = mem.version + 1;
            Object.assign(mem, snap.member, { teamIds: [...(snap.member.teamIds ?? [])], version: nextVersion, updatedAt: isoNow() });
            restored = { ...mem, teamIds: [...mem.teamIds] };
          }
        } else if (snap.action === "create" && snap.createdMemberId) {
          const idx = members.findIndex((m) => m.id === snap.createdMemberId);
          if (idx >= 0) members.splice(idx, 1);
        }
        p.memberId = snap.prev.memberId; p.reviewState = snap.prev.reviewState; p.matchKind = snap.prev.matchKind;
        p.undoSnapshot = null; p.canUnlink = false; p.updatedAt = isoNow();
        return json({ participation: pubPart(p), member: restored });
      }
      return json({ error: { code: "VALIDATION_FAILED", message: "invalid action", retryable: false } }, 400);
    }

    return null;
  }

  return { handle };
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
      // 運営メンバー / チーム — matches the seeded roster below (8 teams, 21 members).
      orgStats: { members: 21, teams: 8 },
      partialErrors: [],
    },
  });
  // Mutable roster state for the interactive admin console (create/edit/assign).
  const roster = createRosterStore();
  // Mutable Inbox + Sent folders (read-state persists; a demo send lands in Sent).
  const mailStore = createMailStore();
  // Mutable Hackit Drive sharing state (grant/change/revoke/link toggle persist).
  const driveShareStore = createDriveShareStore();
  // Mutable 運営メンバー store (teams + members CRUD persists for the session).
  const membersStore = createMembersStore();
  // Read-mostly chat channel set (全体 / チーム別 / 役割別) for the sidebar.
  const chatStore = createChatStore();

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
    // /me reflects the ACTIVE demo account (localStorage-selected) so switching accounts
    // and reloading re-scopes the whole shell — the header title, permissions and mail.
    if (method === "GET" && url.pathname === "/api/v1/me") return json(currentMe());
    // Self password change (#155): demo accepts any current password and reports
    // success (204) so the 設定 → パスワード変更 flow is exercisable end-to-end offline.
    // Nothing is persisted — the demo session is stateless for credentials.
    if (method === "POST" && url.pathname === "/api/v1/me/password") return json(null, 204);
    // Self profile edit (アカウント設定): persist the caller's display name / avatar override
    // (per-account localStorage) and echo the merged result, so the 設定 → アカウント設定 flow
    // is exercisable end-to-end offline and reflects on reload. Nothing leaves the browser.
    if (method === "POST" && url.pathname === "/api/v1/me/profile") {
      const b = (parsedBody ?? {}) as { displayName?: unknown; avatarUrl?: unknown };
      const a = currentAccount();
      const patch: DemoProfileOverride = {};
      if (typeof b.displayName === "string") patch.displayName = b.displayName.trim();
      if ("avatarUrl" in b) patch.avatarUrl = typeof b.avatarUrl === "string" ? b.avatarUrl : null;
      const merged = saveProfileOverride(a.id, patch);
      return json({ displayName: merged.displayName ?? a.displayName, avatarUrl: merged.avatarUrl ?? null });
    }
    // Self 参加届 read/update (アカウント設定 → 参加情報). GET returns the seeded/edited fields;
    // POST persists the full patched set per-account (localStorage) and echoes it back.
    if (method === "GET" && url.pathname === "/api/v1/me/participation") return json(currentParticipation());
    if (method === "POST" && url.pathname === "/api/v1/me/participation") {
      const a = currentAccount();
      const b = (parsedBody ?? {}) as Partial<DemoSelfParticipation>;
      const patch: Partial<DemoSelfParticipation> = {};
      for (const k of PARTICIPATION_FIELDS) {
        if (k in b) patch[k] = (b[k] ?? null) as string | null;
      }
      const merged = { ...currentParticipation(), ...patch };
      saveParticipation(a.id, merged);
      return json(merged);
    }

    const hit =
      roster.handle(method, url.pathname, url, parsedBody) ??
      mailStore.handle(method, url.pathname, url, parsedBody) ??
      driveShareStore.handle(method, url.pathname, url, parsedBody) ??
      membersStore.handle(method, url.pathname, url, parsedBody) ??
      chatStore.handle(method, url.pathname, url, parsedBody) ??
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
