// Composition · assemble FE3–FE7 into the shell FeatureModule array (W7a/W7b).
//
// Every feature (FE3–FE7) now exports a FeatureModule already shaped against
// FE2's canonical contract (../modules/types.tsx): route `lazy` loaders that
// resolve to `{ Component }`, `nav` entries keyed by `path`, and closed
// `IconName` icons. This module's remaining job is integration, not shape
// translation:
//   1. wrap each feature's route element in that feature's runtime Provider
//      (moduleProviders.tsx), all fed by the ONE shell api-client;
//   2. splice FE4's event-scoped task routes under FE3's `/events/:eventId`;
//   3. impose the shell-owned nav ordering (events < tasks < notifications <
//      chat < admin);
//   4. carry each feature's module-level requiredPermissions so registry
//      flatten() ANDs them onto every route (fail-closed authz).
// The result is the array FE2's registerFeatureModules() consumes (main.tsx).
import { createElement, Fragment, useMemo, type ComponentType, type ReactNode } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { appRegistry, type identity } from "@dub/types";
import type { IconName } from "@dub/ui";
import { eventFeatureModule, routePaths } from "@dub/fe3-event-action";
import { notificationsModule } from "@dub/fe5-notification-inbox";
import { adminModule } from "@dub/admin-roster";
// FE4/FE6 have no package export map yet — reached via the single deep-import
// boundary (featureEntries.tsx), never directly.
import { taskModule, eventTaskRoutes, chatFeature, TaskRouteProvider, useTaskRoute } from "./featureEntries.tsx";
import type { TaskRouteContextValue } from "./featureEntries.tsx";
import type { ApiClient } from "../lib/api-client.tsx";
import type { FeatureModule, FeatureRoute, NavEntry } from "../modules/types.tsx";
import { mailRoutes, mailNav } from "../features/mail/index.tsx";
import { MailProvider } from "../features/mail/MailProvider.tsx";
import { usageRoutes, usageNav } from "../features/usage/index.tsx";
import { UsageProvider } from "../features/usage/UsageProvider.tsx";
import { ganttRoutes } from "../features/gantt/index.tsx";
import { GanttProvider } from "../features/gantt/GanttProvider.tsx";
import { GlobalEventSwitcher } from "../features/gantt/GlobalEventSwitcher.tsx";
import { calendarRoutes, calendarNav } from "../features/calendar/index.tsx";
import { CalendarProvider } from "../features/calendar/CalendarProvider.tsx";
import { driveShareRoutes, driveShareNav } from "../features/driveshare/index.tsx";
import { DriveShareProvider } from "../features/driveshare/DriveShareProvider.tsx";
import { lpRoutes, lpNav } from "../features/lp/index.tsx";
import { hrRoutes, hrNav, HrProvider } from "../features/hr/index.tsx";
import { sponsorRoutes, sponsorNav, SponsorProvider } from "../features/sponsor/index.tsx";
import { goalsRoutes, goalsNav, GoalsProvider } from "../features/goals/index.tsx";
import { accountingRoutes, accountingNav, AccountingProvider } from "../features/accounting/index.tsx";
import { slackBotRoutes, slackBotNav, SlackBotProvider } from "../features/slackbot/index.tsx";
import { teireiRoutes, teireiNav, TeireiProvider } from "../features/teirei/index.tsx";
import { AdrProvider, AdrRoute, AdrDecidedSection } from "../features/adr/index.tsx";
import { LpProvider } from "../features/lp/LpProvider.tsx";
import { commanderRoutes, commanderNav } from "../features/commander/index.tsx";
import { CommanderProvider } from "../features/commander/CommanderProvider.tsx";
import { membersRoutes, membersNav } from "../features/members/index.tsx";
import { MembersProvider } from "../features/members/MembersProvider.tsx";
import { participationRoutes } from "../features/participation/index.tsx";
import { ParticipationProvider } from "../features/participation/ParticipationProvider.tsx";
import {
  ChatProviders,
  EventProviders,
  NotificationProviders,
  RosterProviders,
  TaskProviders,
} from "./moduleProviders.tsx";

type PermissionKey = identity.PermissionKey;
type ProviderComponent = ComponentType<{ api: ApiClient; children: ReactNode }>;
type ElementWrapper = (node: ReactNode) => JSX.Element;

/** A feature's route as authored against its own (canonical) shell contract. */
interface SourceRoute {
  path: string;
  lazy: FeatureRoute["lazy"];
  auth: "required" | "public";
  requiredPermissions?: readonly string[];
  children?: readonly SourceRoute[];
}
/** A feature's nav entry as authored against its own shell contract. */
interface SourceNav {
  label: string;
  path: string;
  icon: string;
  order: number;
  badgeSource?: () => number;
}

const asPath = (p: string): `/${string}` => (p.startsWith("/") ? (p as `/${string}`) : (`/${p}` as `/${string}`));

/** Map a free-form icon string onto the shell's closed IconName union (FE1
 *  contract). Retained for callers passing legacy icon aliases; every feature's
 *  own nav already ships a valid IconName, so those pass through untouched.
 *  Unknown icons degrade to a neutral glyph, never crash. */
const ICON_ALIASES: Record<string, IconName> = {
  home: "home",
  calendar: "calendar",
  event: "calendar",
  list: "check-square",
  task: "check-square",
  "check-square": "check-square",
  bell: "bell",
  notifications: "bell",
  chat: "message-square",
  message: "message-square",
  "message-square": "message-square",
  users: "users",
  user: "users",
  shield: "shield",
  settings: "settings",
  history: "file",
  file: "file",
  key: "shield",
};
function toIcon(raw: string | undefined): IconName {
  return (raw && ICON_ALIASES[raw]) || "file";
}

/** Wrap a route element in a feature Provider bound to the shell api-client. */
function providerWrapper(Provider: ProviderComponent, api: ApiClient): ElementWrapper {
  return (node) => createElement(Provider, { api, children: node });
}

// 運営メンバー・名簿 統合アプリの共有サブナビ帯は、以前は各ルートを個別に包む wrapper として
// 本体と一緒に描画していたが、タブ切替のたびに Tabs ごと remount され「バーごとリフレッシュ」して
// 見えた（＋スライド下線リセット）。バーはシェルのレイアウト(shell/router.tsx の ShellRouteContent)で
// 永続マウントし、タブ下の本体だけ Outlet で差し替える方式に移行したため、ここでの chrome ラップは廃止。
// 各セクションは Provider だけで包む（帯はシェル側が pathname で出し分ける）。

/** Wrap a canonical `lazy` loader so the resolved Component mounts inside `wrap`. */
function wrapLazy(lazy: FeatureRoute["lazy"], wrap: ElementWrapper): FeatureRoute["lazy"] {
  return () => lazy().then(({ Component }) => ({ Component: () => wrap(createElement(Component)) }));
}

/** Convert a feature's SourceRoute to a shell FeatureRoute wrapped in `wrap`.
 *  requiredPermissions are cast to PermissionKey[]: FE3/FE4/FE6/FE7 already type
 *  them so; FE5 types them as string[] but the values are catalog keys by
 *  contract (notif:inbox:self / notif:prefs:self, now in PERMISSION_CATALOG). */
function wrapRoute(r: SourceRoute, wrap: ElementWrapper): FeatureRoute {
  const out: FeatureRoute = { path: asPath(r.path), lazy: wrapLazy(r.lazy, wrap), auth: r.auth };
  if (r.requiredPermissions) out.requiredPermissions = [...r.requiredPermissions] as PermissionKey[];
  return out;
}

/** Copy a feature's MODULE-LEVEL requiredPermissions onto the shell module.
 *  registry.flatten() ANDs these onto every route, so dropping them would
 *  SILENTLY weaken each route's authz gate. */
function withModulePerms(source: { requiredPermissions?: readonly string[] }, module: FeatureModule): FeatureModule {
  if (source.requiredPermissions && source.requiredPermissions.length > 0) {
    module.requiredPermissions = [...source.requiredPermissions] as PermissionKey[];
  }
  return module;
}

/** Bridge the REACTIVE `:eventId` route param into FE4's TaskRouteContext, on top
 *  of the currentUserId/permissions TaskProviders already set. Only the event-scoped
 *  task routes carry an eventId, so the injection lives here (not in TaskProviders,
 *  which also serves the paramless マイタスク route and must stay router-context-free
 *  for its isolated unit test). A same-route param change (the header switcher
 *  navigating evt_A→evt_B) re-runs useParams here → new eventId → the gantt reloads. */
function TaskEventIdBridge({ children }: { children: ReactNode }): JSX.Element {
  const params = useParams({ strict: false }) as Record<string, string>;
  const base = useTaskRoute();
  const navigate = useTaskNavigate();
  const eventId = (params.eventId ?? null) as TaskRouteContextValue["eventId"];
  const value = useMemo<TaskRouteContextValue>(() => ({ ...base, eventId, navigate }), [base, eventId, navigate]);
  return createElement(TaskRouteProvider, { value, children });
}

/** #880: shell-router navigation for FE4's ガント / カンバン tabs (no full page load). */
function useTaskNavigate(): (to: string, opts?: { replace?: boolean }) => void {
  const nav = useNavigate();
  return useMemo(() => (to: string, opts?: { replace?: boolean }) => void nav({ to, replace: opts?.replace === true }), [nav]);
}

/** Adds `navigate` to the paramless マイタスク route (TaskProviders stays router-free). */
function TaskNavigateBridge({ children }: { children: ReactNode }): JSX.Element {
  const base = useTaskRoute();
  const navigate = useTaskNavigate();
  const value = useMemo<TaskRouteContextValue>(() => ({ ...base, navigate }), [base, navigate]);
  return createElement(TaskRouteProvider, { value, children });
}

// ── events (FE3) + delegated tasks (FE4 nested under /events/:eventId) ─────────
function adaptEvents(api: ApiClient): FeatureModule {
  const wEvent = providerWrapper(EventProviders, api);
  const wTask = providerWrapper(TaskProviders, api);
  // EventProviders → TaskProviders → TaskEventIdBridge(reactive eventId) → route.
  const wEventTask: ElementWrapper = (node) =>
    wEvent(wTask(createElement(TaskEventIdBridge, { children: node })));
  const wAdr = providerWrapper(AdrProvider, api);
  const src = eventFeatureModule.routes as readonly SourceRoute[];
  const routes: FeatureRoute[] = src.map((r) => {
    // イベント詳細だけ、本体の下に「確定した決定記録」（T-1240）を足す。子ルート（tasks・adrs）は別画面なので影響しない。
    const route = r.path === routePaths.detail
      ? wrapRoute(r, (node) => wEvent(wAdr(createElement(Fragment, null, node, createElement(AdrDecidedSection)))))
      : wrapRoute(r, wEvent);
    // Splice FE4's real event-scoped task nest under FE3's event detail route.
    // FE4 owns these paths; FE3 declares no tasks body, so no duplicate results.
    if (r.path === routePaths.detail) {
      // ガント / タスク inside an event are the タスク app's views (#880): AND app:tasks:view so the
      // deep link matches the launcher and gantt-service / task-service (which demand it too).
      route.children = (eventTaskRoutes as readonly SourceRoute[]).map((tr) =>
        withTasksAppGate(wrapRoute(tr, wEventTask)),
      );
      // 決定記録（ADR・T-1240）。/events/:eventId/adrs。読むのは event:read、作るボタンは画面側が event:write で出す。
      route.children.push({
        path: "/events/:eventId/adrs",
        lazy: () => Promise.resolve({ Component: () => wEvent(wAdr(createElement(AdrRoute))) }),
        auth: "required",
        requiredPermissions: ["event:read"] as PermissionKey[],
      });
    }
    return route;
  });
  // FE3 declares its own /events nav (order 20); the shell owns top-level nav
  // ordering and pins events first (order 10). イベントは誤って launcher/ナビから
  // 外れていたためユーザー承認で復活（アプリを減らさない原則）。メールアドレス管理
  // (/admin/email-routing) だけは意図的撤去のまま。
  const nav: NavEntry[] = [{ label: "イベント", path: routePaths.list, icon: "calendar", order: 10 }];
  return withModulePerms(eventFeatureModule, { id: "events", routes, nav });
}

// ── tasks (FE4 top-level /me/tasks) ───────────────────────────────────────────
/** The タスク app = カンバン (/me/tasks) + ガント (/gantt, /events/:id/tasks/gantt) (#880). */
export const TASKS_TILE_LABEL = "タスク";

/** AND the タスク app's view key onto a route that lives outside the tasks module. */
function withTasksAppGate(route: FeatureRoute): FeatureRoute {
  const viewKey = appRegistry.appViewKey("tasks");
  if (viewKey) route.requiredPermissions = [...new Set([...(route.requiredPermissions ?? []), viewKey])];
  return route;
}

// ── tasks: カンバン (FE4 /me/tasks) + ガント (shell /gantt landing) — ONE app ─────────────
// オーナー指示 2026-12-06: マイタスクとガントは完全に 1 つのアプリ「タスク」。タイル 1 つ・ロール管理の行
// 1 つ・権限 app:tasks:* 1 組 (旧 app:gantt:* は引退。identity/0043 と policy.RETIRED_APP_ACCESS_KEYS)。
// 入口 /tasks は、この端末で前回開いていたタブ (初回はカンバン) へ移る。/me/tasks・/gantt・
// /events/:id/tasks/gantt はそのまま開ける (ブックマーク)。
// The /gantt landing lists the user's events and opens the chosen event's Gantt (the task Gantt
// itself is event-scoped and nests under FE3's /events/:eventId). The header イベント switcher
// self-gates to gantt/tasks routes; placed "leading" = LEFT of the 9-dot AppLauncher.
function adaptTasks(api: ApiClient): FeatureModule {
  const wTask = providerWrapper(TaskProviders, api);
  const wrap: ElementWrapper = (node) => wTask(createElement(TaskNavigateBridge, { children: node }));
  const wGantt = providerWrapper(GanttProvider, api);
  const routes = [
    ...(taskModule.routes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap)),
    ...(ganttRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wGantt)),
  ];
  const nav: NavEntry[] = (taskModule.nav as readonly SourceNav[]).map((n, i) => ({
    label: TASKS_TILE_LABEL,
    path: n.path,
    icon: n.icon as IconName,
    order: 20 + i,
    aliasPaths: ["/me/tasks", ...ganttRoutes.map((r) => r.path)],
    keywords: ["gantt", "kanban", "ガント", "ガントチャート", "カンバン", "マイタスク"],
  }));
  const module = withModulePerms(taskModule, { id: "tasks", routes, nav });
  module.headerWidget = () => wGantt(createElement(GlobalEventSwitcher));
  module.headerWidgetPlacement = "leading";
  return module;
}

// ── notifications (FE5) ───────────────────────────────────────────────────────
function adaptNotifications(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(NotificationProviders, api);
  const routes = (notificationsModule.routes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = (notificationsModule.nav as readonly SourceNav[]).map((n, i) => {
    const e: NavEntry = { label: n.label, path: n.path, icon: n.icon as IconName, order: 30 + i };
    if (n.badgeSource) e.badgeSource = n.badgeSource;
    return e;
  });
  const module: FeatureModule = { id: "notifications", routes, nav };
  // FE5's routes are per-route gated (inbox / prefs); every notifications route
  // additionally requires the self-service inbox scope. FE5 does not declare a
  // module-level perm, so the shell imposes it here (registry.flatten ANDs it
  // onto both routes) — the frozen self-service authz gate.
  module.requiredPermissions = ["notif:inbox:self"];
  if (notificationsModule.headerWidget) {
    const Bell = notificationsModule.headerWidget;
    module.headerWidget = () => wrap(createElement(Bell));
  }
  return module;
}

// ── chat (FE6) ────────────────────────────────────────────────────────────────
function adaptChat(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(ChatProviders, api);
  const routes = (chatFeature.routes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = (chatFeature.nav as readonly SourceNav[]).map((n) => {
    const e: NavEntry = { label: n.label, path: n.path, icon: n.icon as IconName, order: 40 };
    if (n.badgeSource) e.badgeSource = n.badgeSource;
    return e;
  });
  return withModulePerms(chatFeature, { id: "chat", routes, nav });
}

// ── mail (FE2-local feature module) ───────────────────────────────────────────
// Unlike FE3–FE7, mail has no separate front-end package: it lives in the shell
// (apps/fe2-app-shell/src/features/mail). It still ships a canonical FeatureModule
// so it registers, routes, and authz-gates exactly like the others. Its routes are
// wrapped in MailProvider (MailApi built from the one shell api-client); nav sits
// after chat (order 45) and before admin.
function adaptMail(api: ApiClient): FeatureModule {
  // スポンサーの Provider も重ねる: スレッドから営業先へメールアドレスを紐付ける (SponsorMailLink)。
  const withSponsor = providerWrapper(SponsorProvider, api);
  const withMail = providerWrapper(MailProvider, api);
  const wrap: ElementWrapper = (node) => withMail(withSponsor(node));
  const routes = (mailRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = mailNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 45 }));
  return { id: "mail", routes, nav };
}

// ── usage (FE2-local feature module) ──────────────────────────────────────────
// Like mail, the free-tier usage & billing-guard dashboard lives in the shell
// (apps/fe2-app-shell/src/features/usage) rather than a separate FE package. It
// ships a canonical FeatureModule so it registers, routes, and authz-gates exactly
// like the others. Its route is wrapped in UsageProvider (UsageApi built from the
// one shell api-client); nav sits after mail (order 46), before admin. The route +
// nav carry auth:"required" but no requiredPermissions, matching usage-meter's server
// gate: any signed-in user may view the (safe) free-tier numbers, so the launcher tile
// shows and the route renders for everyone logged in. (The adapter still copies through
// any requiredPermissions if a future policy adds one.)
function adaptUsage(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(UsageProvider, api);
  const routes = (usageRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = usageNav.map((n) => {
    const e: NavEntry = { label: n.label, path: n.path, icon: n.icon, order: 46 };
    if (n.requiredPermissions) e.requiredPermissions = [...n.requiredPermissions] as PermissionKey[];
    return e;
  });
  return { id: "usage", routes, nav };
}

// ── calendar (FE2-local feature module) ───────────────────────────────────────
// カレンダー is a NEW launcher app that renders the SAME task data as マイタスク (FE4
// list) and the ガントチャート — it reads the canonical task-service list
// (GET /api/v1/tasks, @dub/types task) via the one shell api-client and plots tasks
// by 期限(dueAt) / 期間(startAt〜dueAt) on a month/week grid. No new backend, no schema
// change (additive read-only view). Nav sits right after gantt (order 22) so the three
// task views (マイタスク・ガント・カレンダー) cluster together; carries task:read so the
// tile shows only for users who can read tasks (matching マイタスク/ガント).
function adaptCalendar(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(CalendarProvider, api);
  const routes = (calendarRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = calendarNav.map((n) => {
    const e: NavEntry = { label: n.label, path: n.path, icon: n.icon, order: 22 };
    if (n.requiredPermissions) e.requiredPermissions = [...n.requiredPermissions] as PermissionKey[];
    return e;
  });
  return { id: "calendar", routes, nav };
}

// ── members (FE2-local feature module) ────────────────────────────────────────
// 運営メンバー管理 (invite status + team membership; the GUI replacement for the
// hand-maintained 組織図 PDF). Like mail/usage it lives in the shell (features/members)
// rather than a separate FE package. Nav sits after usage (order 47), before admin.
// Route gate = identity:read; write actions are re-authorized server-side (identity:admin).
const isMailRosterRoute = (r: SourceRoute): boolean => r.path.startsWith("/admin/users");

function adaptMembers(api: ApiClient): FeatureModule {
  const provider = providerWrapper(MembersProvider, api);
  // サブナビ帯はシェルのレイアウトで永続表示するので、ここは Provider だけで包む（帯は敷かない）。
  const routes = (membersRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, provider));
  // 統合タイル「運営メンバー・名簿」。運営メンバー(member-service) と 名簿(FE7 /admin/users) を
  // 同じアプリとして開く（参加届＋回答は人事タイルへ移した）。名簿の個別タイルは廃止し、この
  // タイル内の共有サブナビ(MemberRosterNav)から横断する。ロール管理(/admin/roles) だけは独立タイル
  // として adaptAdmin が別に出す（ユーザー明示指示: ロールを外に括り出す）。
  const nav: NavEntry[] = membersNav.map((n) => ({ label: "運営メンバー・名簿", path: n.path, icon: n.icon, order: 47 }));
  // メール名簿は実装こそ FE7 だが 運営メンバーアプリの範囲で開閉する (app:admin:view では制御しない)。
  const rosterProvider = providerWrapper(RosterProviders, api);
  const mailRoster = (adminModule.routes as readonly SourceRoute[])
    .filter(isMailRosterRoute)
    .map((r) => wrapRoute(r, rosterProvider));
  return { id: "members", routes: [...routes, ...mailRoster], nav };
}

// ── participation (FE2-local feature module) ──────────────────────────────────
// 参加届: a signed-in 運営 files their own 参加届, which member-service reflects onto
// the roster (招待中→追加済, or a new 追加済 member). Like mail/members it lives in the
// shell (features/participation) and rides the one api-client. Nav sits after members
// (order 49), before admin. No requiredPermissions — the submit endpoint is open to any
// authenticated user, so the launcher tile shows for everyone signed in; the roster
// write is re-authorized server-side by member-service.
function adaptParticipation(api: ApiClient): FeatureModule {
  const provider = providerWrapper(ParticipationProvider, api);
  // オンボーディング案内 と 参加届の回答 は人事アプリのタブ (features/hr/HrTabs)。ページ側が
  // 人事のタブ帯を描くので、ここは Provider だけで包む。
  const routes = (participationRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, provider));
  // 個別ランチャータイルは廃止（nav=[]）。人事タイル内のタブからのみ横断する
  // （ユーザー明示指示: 運営メンバーから人事へ移す）。ルート/Provider は維持し deep-link も生存。
  const nav: NavEntry[] = [];
  return { id: "participation", routes, nav };
}

// ── driveshare (FE2-local feature module) ─────────────────────────────────────
// Like mail/usage, the Hackit Drive sharing manager lives in the shell
// (apps/fe2-app-shell/src/features/driveshare) rather than a separate FE package. Its
// route is wrapped in DriveShareProvider (DriveShareApi built from the one shell
// api-client); nav sits after members (order 48), before admin. The backend
// (drive-share-service) is the authoritative drive:read/drive:write gate.
function adaptDriveShare(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(DriveShareProvider, api);
  const routes = (driveShareRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = driveShareNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 48 }));
  return { id: "driveshare", routes, nav };
}

// ── lp (FE2-local feature module) ─────────────────────────────────────────────
// LP管理: 北陸ITカンファレンス LP のバージョン一覧 + 流入ログ(ログ管理)。mail/usage と同じく
// シェル内(features/lp)に住む。バージョン一覧は静的カタログだが、ログ管理(/lp/visits)は
// /api/v1/lp/* を読むので driveshare と同様に LpProvider(= 1 つのシェル api-client 由来の
// LpApi)で全ルートを包む。nav は driveshare の後・admin の前(order 49)。実際の per-app
// ゲートは withAppAccessGate が app:lp:view を各ルート/タイルに AND する（APP_MANIFEST 由来）。
function adaptLp(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(LpProvider, api);
  const routes = (lpRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = lpNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 49 }));
  return { id: "lp", routes, nav };
}

// ── hr (FE2-local feature) ────────────────────────────────────────────────────
// 人事: 面談 → 採用 → オンボーディング。member-service /members/hr/* を読む/書くので
// HrProvider で包む。nav は LP管理 の後 (order 50)。per-app ゲートは withAppAccessGate が
// app:hr:view を AND する。未公開 (PUBLISHED_APPS 外) なので admin 以外はグレー。
function adaptHr(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(HrProvider, api);
  const routes = (hrRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = hrNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 50 }));
  return { id: "hr", routes, nav };
}

// ── sponsor (FE2-local feature) ───────────────────────────────────────────────
// スポンサー: 名刺をカメラで撮ってチームで共有。member-service /members/sponsor/* を読む/書くので
// SponsorProvider で包む。nav は人事の隣 (order 50)。per-app ゲートは withAppAccessGate が
// app:sponsor:view を AND する。未公開 (PUBLISHED_APPS 外) なので admin 以外はグレー。
function adaptSponsor(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(SponsorProvider, api);
  const routes = (sponsorRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = sponsorNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 50 }));
  return { id: "sponsor", routes, nav };
}

// ── goals (FE2-local feature) ─────────────────────────────────────────────────
// 目標管理: チームの月間目標と KPI。member-service /members/goals を読む/書くので GoalsProvider で包む。
// nav はスポンサーの隣 (order 51)。未公開 (PUBLISHED_APPS 外) なので admin 以外はグレー。
function adaptGoals(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(GoalsProvider, api);
  const routes = (goalsRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = goalsNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 51 }));
  return { id: "goals", routes, nav };
}

// ── accounting (FE2-local feature) ────────────────────────────────────────────
// 会計: 団体の発行者情報 (領収書の発行者欄)。member-service /members/accounting/issuer を読む/書くので
// AccountingProvider で包む。nav は目標管理の隣 (order 52)。未公開 (PUBLISHED_APPS 外) なので admin 以外はグレー。
function adaptAccounting(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(AccountingProvider, api);
  const routes = (accountingRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = accountingNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 52 }));
  return { id: "accounting", routes, nav };
}

// ── slackbot (FE2-local feature) ──────────────────────────────────────────────
// Slack bot: Dub の Slack ボットで定型メッセージを送る。chat-service /chat/slack-bots を読む/書くので
// SlackBotProvider で包む。nav は会計の隣 (order 53)。未公開 (PUBLISHED_APPS 外) なので admin 以外はグレー。
function adaptSlackBot(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(SlackBotProvider, api);
  const routes = (slackBotRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = slackBotNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 53 }));
  return { id: "slackbot", routes, nav };
}

// ── teirei (FE2-local feature) ────────────────────────────────────────────────
// 定例 Meeting: カレンダーの繰り返しの定例 × Drive の議事録・資料。drive-share-service /meetings/teirei を読む/書くので
// TeireiProvider で包む。nav は会計の隣 (order 54)。未公開 (PUBLISHED_APPS 外) なので admin 以外はグレー。
function adaptTeirei(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(TeireiProvider, api);
  const routes = (teireiRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = teireiNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 54 }));
  return { id: "teirei", routes, nav };
}

// ── commander (FE2-local feature) ─────────────────────────────────────────────
// Commander drives the operator's LOCAL Claude Code exec bridge and gates demo→staging→
// prod phase moves. Admin/dev tooling: it can spawn arbitrary Claude Code locally, so the
// route is gated on identity:admin (module-level) in addition to the per-app app:commander:view
// key that withAppAccessGate ANDs on. It is intentionally NOT in releaseGate PUBLISHED_APPS,
// so members see it greyed (member-hidden) until explicitly released. The Provider only hands
// over the api-client for the relay ticket; the console/board data itself comes from the
// operator's PC (loopback directly, or over the commander-relay WebSocket when deployed).
function adaptCommander(api: ApiClient): FeatureModule {
  const wrap = providerWrapper(CommanderProvider, api);
  const routes = (commanderRoutes as readonly SourceRoute[]).map((r) => wrapRoute(r, wrap));
  const nav: NavEntry[] = commanderNav.map((n) => ({ label: n.label, path: n.path, icon: n.icon, order: 51 }));
  const module: FeatureModule = { id: "commander", routes, nav };
  module.requiredPermissions = ["identity:admin"]; // admin-only (dangerous: spawns local Claude Code)
  return module;
}

// ── admin (FE7) ───────────────────────────────────────────────────────────────
function adaptAdmin(api: ApiClient): FeatureModule {
  const provider = providerWrapper(RosterProviders, api);
  // 名簿(/admin/users*) は「運営メンバー・名簿」統合タイルの一部。共有サブナビ帯はシェルのレイアウトで
  // 永続表示するので Provider だけで包む（帯はシェルが pathname=/admin/users で出し、/admin/roles では
  // 出さない）。ロール管理(/admin/roles*) は独立タイルとして単独で成立する（従来どおり帯なし）。
  const src = adminModule.routes as readonly SourceRoute[];
  const routes = src.filter((r) => !isMailRosterRoute(r)).map((r) => wrapRoute(r, provider));
  // 独立ランチャータイルは「ロール管理」(/admin/roles) の 1 つだけ。名簿(/admin/users) は運営メンバー・
  // 名簿タイル内の共有サブナビ(MemberRosterNav)から開くので個別タイルを出さない。変更履歴(/admin/history)
  // の UI は撤去済み（ルート/コンポーネントごと削除・監査ログのデータ基盤は残置）。route ガード
  // (requiredPermissions)・headerWidget は維持。名簿のルートは adaptMembers が持つ。
  const nav: NavEntry[] = [{ label: "ロール管理", path: "/admin/roles", icon: "shield", order: 50 }];
  return withModulePerms(adminModule, { id: "admin", routes, nav });
}

/** Stamp the owning module id onto every nav entry so the launcher/route guard can
 *  look up the app's member-release status (lib/releaseGate). Done once here rather
 *  than in each adaptX so the appId can never drift from the module it belongs to. */
function withNavAppId(module: FeatureModule): FeatureModule {
  module.nav = module.nav.map((n) => ({ ...n, appId: module.id }));
  return module;
}

/** AND the app's per-app `app:<id>:view` access key onto the module (so registry.flatten
 *  gates every route — the deep-link 403) AND onto each nav entry (so the launcher greys
 *  the tile for a role without it). This is the ACTUAL per-app gate: turning app:<id>:view
 *  off for a role now hides+blocks exactly that one app (gantt/参加届 included), independent
 *  of the shared domain permission it historically rode. Non-breaking: an additive backfill
 *  (identity-roster) grants the key to every role that can reach the app today, so no one
 *  loses access on rollout. Fail-closed: while /me loads, can() is false → gated. */
function withAppAccessGate(module: FeatureModule): FeatureModule {
  const viewKey = appRegistry.appViewKey(module.id);
  if (!viewKey) return module; // unreachable: every module id is a canonical app
  const add = (perms: readonly PermissionKey[] | undefined): PermissionKey[] => [
    ...new Set([...(perms ?? []), viewKey]),
  ];
  module.requiredPermissions = add(module.requiredPermissions);
  module.nav = module.nav.map((n) => ({ ...n, requiredPermissions: add(n.requiredPermissions) }));
  return module;
}

/**
 * The assembled shell FeatureModule array, ordered [events, tasks,
 * notifications, chat, mail, usage, members, participation, driveshare, admin, commander]. Each module's routes are wrapped in its runtime
 * Provider fed by `api` (src/lib/api-client.tsx). Hand this to
 * registerFeatureModules() in main.tsx.
 */
export function assembleFeatureModules(api: ApiClient): FeatureModule[] {
  const modules = [
    adaptEvents(api),
    adaptTasks(api),
    adaptCalendar(api),
    adaptNotifications(api),
    adaptChat(api),
    adaptMail(api),
    adaptUsage(api),
    adaptMembers(api),
    adaptParticipation(api),
    adaptDriveShare(api),
    adaptLp(api),
    adaptHr(api),
    adaptSponsor(api),
    adaptGoals(api),
    adaptAccounting(api),
    adaptSlackBot(api),
    adaptTeirei(api),
    adaptAdmin(api),
    adaptCommander(api),
  ].map(withNavAppId).map(withAppAccessGate);
  return modules;
}

export { adaptEvents, adaptTasks, adaptCalendar, adaptNotifications, adaptChat, adaptMail, adaptUsage, adaptMembers, adaptParticipation, adaptDriveShare, adaptLp, adaptHr, adaptSponsor, adaptGoals, adaptAccounting, adaptSlackBot, adaptTeirei, adaptAdmin, adaptCommander, toIcon };
