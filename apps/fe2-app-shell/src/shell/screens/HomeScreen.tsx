// Home / dashboard (design 2-1, revamp → "ダッシュボード"). FE2 owns the frame.
//
// The screen opens with a KPI row so the whole operation reads at a glance: a live
// countdown to 本戦, task-completion and free-tier gauges, and the live unread /
// upcoming-event counts. Below it, two visualization cards (無料枠の使用状況・タスクの
// 内訳) make the percentages tangible, then the full app launchpad (every app kept —
// this is the daily workspace), and a right rail of live panels (直近のイベント・未読の
// 通知) unchanged from the launchpad.
//
// Data honesty: every figure is LIVE. The countdown comes from the wall clock; the
// unread count, upcoming events, task-completion breakdown, free-tier usage and
// member/team counts are all aggregated by /bff/home (from notification / event /
// task-service / usage-meter / member-service). Partial upstream failure is surfaced
// per-frame via useBffHome().errorFor — the affected tile/card shows "取得できませんでした"
// while the rest stay live; no global toast. FE3–FE7 may still contribute a
// homeWidget; each renders in its own boundary.
import { useLayoutEffect, useRef, type RefObject } from "react";
import { Badge, Button, Card, Icon, PageHeader, SkeletonLoader } from "@dub/ui";
import { toCssVarName } from "@dub/tokens";
import { useSetCurrentEventId } from "@dub/fe3-event-action";
import type { ApiClient } from "../../lib/api-client.tsx";
import type { HomeWidget } from "../../modules/types.tsx";
import { useBffHome } from "../../bff/useBffHome.tsx";
import { useConferenceEvents } from "./dashboard/useConferenceEvents.ts";
import { useRecentVisits } from "../useVisitTracker.tsx";
import { saveSelectedEvent } from "../../features/gantt/selectedEventStore.ts";
import { renderHomeWidget } from "./HomeWidgetFrame.tsx";
import { LoadErrorState } from "../LoadErrorState.tsx";
import { KpiTile } from "./dashboard/KpiTile.tsx";
import { RegularMeetingsCard } from "./dashboard/RegularMeetingsCard.tsx";
import { Meter, SegmentBar } from "./dashboard/DashboardCharts.tsx";
import {
  daysUntil,
  freeTierFromMetrics,
  pickConference,
  statusMeta,
  taskCompletionPct,
  taskSegmentsFromCounts,
  taskTotal,
  usageStatusFromPct,
  worstFreeTier,
  FREE_TIER_UNAVAILABLE_LABEL,
  type MetricStatus,
} from "./dashboard/dashboardData.ts";

type IconName = Parameters<typeof Icon>[0]["name"];

interface AppTile {
  id: string;
  label: string;
  desc: string;
  icon: IconName;
  path: string;
}

// The primary app launchpad. Paths mirror the registered feature nav entries
// (see composition.test.tsx) so a tile always lands on a real, populated route.
// We never hide apps here — this is the full daily-workspace set.
const APP_TILES: AppTile[] = [
  { id: "events", label: "イベント", desc: "運営中のイベントと進行", icon: "calendar", path: "/events" },
  // #880: マイタスクとガントは 1 つのアプリ「タスク」(中のタブで カンバン / ガント。前回のタブで開く)。
  { id: "tasks", label: "タスク", desc: "自分のタスク（カンバン）と全体スケジュール（ガント）", icon: "check-square", path: "/tasks" },
  // カレンダーもランチャーシート経由でしか開けなかったのでタイルを出す。
  { id: "calendar", label: "カレンダー", desc: "予定の確認と追加", icon: "calendar", path: "/calendar" },
  { id: "notifications", label: "通知", desc: "お知らせ一覧", icon: "bell", path: "/notifications" },
  { id: "chat", label: "チャット", desc: "チームのやりとり", icon: "message-square", path: "/chat" },
  { id: "mail", label: "メール", desc: "運営メールの送受信", icon: "inbox", path: "/mail" },
  { id: "usage", label: "無料枠", desc: "利用状況と課金ガード", icon: "shield", path: "/usage" },
  { id: "members", label: "運営メンバー", desc: "メンバーとチーム", icon: "users", path: "/members" },
  { id: "driveshare", label: "Drive共有", desc: "共有ファイルと権限", icon: "file", path: "/driveshare" },
  // LP管理 はランチャーシート経由でしか開けず「どこにあるか分からない」状態だったのでタイルを出す。
  { id: "lp", label: "LP管理", desc: "LPの版・流入URL・流入ログ", icon: "megaphone", path: "/lp" },
  { id: "hr", label: "人事", desc: "面談・採用・オンボーディング", icon: "user", path: "/hr" },
  { id: "sponsor", label: "スポンサー", desc: "名刺と営業の進捗・目標をチームで共有", icon: "folder", path: "/sponsor" },
  { id: "goals", label: "目標管理", desc: "チームの月間目標と KPI の進捗", icon: "flag", path: "/goals" },
  { id: "accounting", label: "会計", desc: "領収書の発行者情報（所在地・登録番号）", icon: "file", path: "/accounting" },
  { id: "slackbot", label: "Slack bot", desc: "Slack への告知・定型メッセージを送る", icon: "megaphone", path: "/slack-bot" },
  { id: "teirei", label: "定例 Meeting", desc: "カレンダーの定例ごとに Drive の議事録・資料をまとめる", icon: "users", path: "/teirei" },
  { id: "sns", label: "SNS投稿", desc: "インスタのストーリーを Dub から送る", icon: "megaphone", path: "/sns" },
];

/** One clickable app tile. Renders as an anchor (real href for accessibility /
 *  hover-URL / cmd-click) but performs SPA navigation via onNavigate when wired;
 *  in unit tests (no onNavigate) it is an inert, present anchor. */
function NavTile({
  tile,
  badge,
  onNavigate,
}: {
  tile: AppTile;
  badge?: number;
  onNavigate?: (path: string) => void;
}): JSX.Element {
  const hasBadge = typeof badge === "number" && badge > 0;
  return (
    <a
      href={tile.path}
      className="fe2-home-tile"
      data-testid={`fe2-home-tile-${tile.id}`}
      title={tile.desc}
      aria-label={hasBadge ? `${tile.label}（${badge}）へ移動` : `${tile.label}へ移動`}
      onClick={(e) => {
        if (onNavigate) {
          e.preventDefault();
          onNavigate(tile.path);
        }
      }}
    >
      <span className="fe2-home-tile-icon" aria-hidden="true">
        <Icon name={tile.icon} />
      </span>
      <span className="fe2-home-tile-label">{tile.label}</span>
      {hasBadge ? (
        <span className="fe2-home-tile-badge" data-testid={`fe2-home-tile-${tile.id}-badge`}>
          {badge}
        </span>
      ) : null}
    </a>
  );
}

/** Higher completion is better (opposite of usage): good ≥60, warn ≥30, else critical. */
function completionStatus(pct: number): MetricStatus {
  if (pct >= 60) return "good";
  if (pct >= 30) return "warn";
  return "critical";
}

/** Shown when no upcoming 本戦 has a date (the source of truth is the イベントアプリ). */
export const COUNTDOWN_UNSET_HINT = "開催日が未設定です — イベントアプリで入力してください";

/** Countdown urgency: ≤3d 逼迫, ≤7d 注意, else 情報. */
function countdownStatus(days: number): MetricStatus {
  if (days <= 3) return "critical";
  if (days <= 7) return "warn";
  return "info";
}

// Shell content bottom padding (@dub/ui `.shellContent` uses --dub-space-6 = 24px).
// Left over below the clamped dashboard so the shell总高 lands on exactly 100vh.
const SHELL_CONTENT_PAD_BOTTOM = 24;
const MIN_DASHBOARD_H = 360;

/** Locks the dashboard to a single viewport (hard requirement: Home never scrolls
 *  the page). Measures the element's offset from the top of the window — the shell
 *  header + content padding stacked above it — and sets its height to fill the rest,
 *  minus the shell's bottom padding. With `overflow: hidden` on the dashboard, any
 *  surplus content is absorbed by the internal scroll regions (event list / app
 *  grid) rather than the page. Recomputes on resize (the header can re-wrap narrow). */
function useViewportFit<T extends HTMLElement>(): RefObject<T> {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof window === "undefined") return;
    const apply = (): void => {
      const top = el.getBoundingClientRect().top;
      const h = Math.max(MIN_DASHBOARD_H, window.innerHeight - top - SHELL_CONTENT_PAD_BOTTOM);
      el.style.height = `${h}px`;
    };
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, []);
  return ref;
}

// Max rows shown in the "最近開いた" card (the store keeps up to 8; the card shows
// the freshest handful so the rail stays compact within the one-viewport dashboard).
const RECENT_VISIBLE = 5;

/** "最近開いた" — one-click jump back to recently visited pages (P3-1). Reads the
 *  client-side visit history and navigates via the shell router. Hidden until the
 *  viewer has opened at least one trackable page. */
function RecentOpenedCard({ onNavigate }: { onNavigate?: (path: string) => void }): JSX.Element | null {
  const visits = useRecentVisits();
  if (visits.length === 0) return null;
  const rows = visits.slice(0, RECENT_VISIBLE);
  return (
    <Card
      testId="fe2-home-recent"
      header={
        <span className="fe2-stat-label">
          <Icon name="clock" />
          最近開いた
        </span>
      }
    >
      <ul className="fe2-list fe2-home-recent-scroll">
        {rows.map((v) => (
          <li key={v.path} className="fe2-list-row">
            <a
              href={v.path}
              className="fe2-list-link"
              data-testid={`fe2-home-recent-item-${v.path}`}
              title={`${v.label}（${v.app}）へ移動`}
              onClick={(e) => {
                if (onNavigate) {
                  e.preventDefault();
                  onNavigate(v.path);
                }
              }}
            >
              <span className="fe2-recent-icon" aria-hidden="true">
                <Icon name={v.icon} />
              </span>
              <span className="fe2-list-main">
                <span className="fe2-list-title">{v.label}</span>
                {v.app !== v.label ? <span className="fe2-list-meta">{v.app}</span> : null}
              </span>
              <Icon name="chevron-right" />
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function HomeScreen({
  api,
  homeWidgets = [],
  onOpenNotifications,
  onNavigate,
}: {
  api: ApiClient;
  homeWidgets?: HomeWidget[];
  // When provided, the "未読の通知" card becomes a button that opens the shared
  // notification dialog — the SAME modal the header bell opens.
  onOpenNotifications?: () => void;
  // SPA navigation for the app tiles / event rows / "すべて見る" links. Threaded
  // from the shell router (main.tsx wires router.navigate). Absent in unit tests.
  onNavigate?: (path: string) => void;
}): JSX.Element {
  const { data, isPending, error: homeError, errorFor, refetch } = useBffHome(api);
  // Drives the same "current event" selection the header's イベント switcher
  // (GlobalEventSwitcher) and the Event app hub (/events → EventHubPage) read —
  // see openEvent() below.
  const setCurrentEvent = useSetCurrentEventId();
  const eventsError = errorFor("event-service");
  // The gateway BFF (bff-home) reports the notification upstream as "notification-service"
  // (same "<svc>-service" convention as "event-service"). Matching it here restores the
  // "取得できませんでした" card when notification-service degrades — previously the mismatched
  // "notification" key silently left the card at 未読 0 件 (bugfix).
  const notificationsError = errorFor("notification-service");
  const taskError = errorFor("task-service");
  const usageError = errorFor("usage-meter");
  const membersError = errorFor("member-service");

  const events = data?.upcomingEvents ?? [];
  const conferenceQuery = useConferenceEvents(api);
  const unread = data?.unreadCount ?? 0;

  // Live dashboard aggregates from /bff/home. A source in partialErrors leaves its
  // field undefined → we show "—"/an in-frame error rather than a misleading 0.
  const segments = taskSegmentsFromCounts(data?.taskSummary?.byStatus ?? {});
  const hasTasks = data?.taskSummary !== undefined && !taskError;
  const freeTier = usageError ? [] : freeTierFromMetrics(data?.usageSummary?.metrics ?? []);
  const worst = worstFreeTier(freeTier);
  // Metrics exist but none could be measured (e.g. usage-meter has no Cloudflare token)
  // → say so instead of showing "データがありません" or a fake 0%.
  const freeTierUnavailable = freeTier.length > 0 && worst === null;
  const orgMembers = membersError ? undefined : data?.orgStats?.members;
  const orgTeams = membersError ? undefined : data?.orgStats?.teams;

  // Live counts injected onto the matching tile (only when that aggregate is
  // healthy — a partial error hides the number rather than showing a wrong 0).
  const badgeFor = (id: string): number | undefined => {
    if (isPending) return undefined;
    if (id === "events") return eventsError ? undefined : events.length;
    if (id === "notifications") return notificationsError ? undefined : unread;
    return undefined;
  };

  const go = (path: string) => (e: { preventDefault(): void }) => {
    if (onNavigate) {
      e.preventDefault();
      onNavigate(path);
    }
  };

  // Open an event from the "直近のイベント" row: select it in the SAME store the
  // header's イベント switcher and the Event app hub read (useCurrentEventId), then
  // land on the hub itself (/events) — the normal Event app home, already showing
  // that event — rather than the standalone :eventId detail route (a separate
  // screen reachable only from here; ユーザー指摘 = "遷移先が本来のイベント画面と
  // 別物になる"). Mirrors GlobalEventSwitcher's select() (saveSelectedEvent +
  // setCurrentEvent) minus its gantt-specific destination.
  const openEvent = (eventId: string) => (e: { preventDefault(): void }) => {
    saveSelectedEvent(eventId);
    setCurrentEvent(eventId);
    if (onNavigate) {
      e.preventDefault();
      onNavigate("/events");
    }
  };

  // ── derived KPI values ────────────────────────────────────────────────────────
  // 本戦 = the conference event's startsAt, i.e. the 開始日時 entered in the イベントアプリ.
  // No upcoming date → an explicit 未設定 tile (never a hardcoded fallback date).
  const conference = pickConference([...events, ...conferenceQuery.events]);
  const days = conference ? daysUntil(conference.dateISO) : null;
  const cdStatus = days === null ? "info" : countdownStatus(days);
  const completion = taskCompletionPct(segments);
  const compStatus = completionStatus(completion);
  const worstStatus = worst ? usageStatusFromPct(worst.pct) : "info";
  const unreadStatus: MetricStatus = notificationsError ? "info" : unread > 0 ? "warn" : "good";

  const rootRef = useViewportFit<HTMLElement>();

  // The whole /bff/home call failed: say so (+ 再試行) instead of a dashboard of 0s.
  if (homeError) {
    return (
      <main ref={rootRef} data-testid="fe2-home" className="fe2-home fe2-dashboard">
        <PageHeader testId="fe2-home-header" title="ダッシュボード" />
        <LoadErrorState error={homeError} onRetry={refetch} subject="ダッシュボード" testId="fe2-home-error" />
      </main>
    );
  }

  return (
    <main ref={rootRef} data-testid="fe2-home" className="fe2-home fe2-dashboard">
      <PageHeader
        testId="fe2-home-header"
        title="ダッシュボード"
        description="DevHub 運営の概況 — 主要指標と各機能へのショートカット"
      />

      {/* ── KPI row: at-a-glance overview ─────────────────────────────────────── */}
      <section className="fe2-kpi-row" aria-label="概況の主要指標" data-testid="fe2-home-kpis">
        {isPending ? (
          <>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="fe2-kpi fe2-kpi-skeleton" data-testid="fe2-home-kpi-skeleton">
                <SkeletonLoader lines={3} />
              </div>
            ))}
          </>
        ) : (
          <>
            {conference && days !== null ? (
              <KpiTile
                testId="fe2-kpi-countdown"
                icon="clock"
                label="開催まで"
                value={String(days)}
                unit="日"
                status={cdStatus}
                hint={`${conference.name}・${conference.dateLabel}`}
              />
            ) : conferenceQuery.isPending ? (
              <div className="fe2-kpi fe2-kpi-skeleton" data-testid="fe2-kpi-countdown-skeleton">
                <SkeletonLoader lines={3} />
              </div>
            ) : (
              <KpiTile
                testId="fe2-kpi-countdown"
                icon="clock"
                label="開催まで"
                value="—"
                status="info"
                hint={conferenceQuery.isError ? "取得できませんでした" : COUNTDOWN_UNSET_HINT}
              />
            )}
            <KpiTile
              testId="fe2-kpi-tasks"
              icon="check-square"
              label="タスク完了率"
              value={hasTasks ? `${Math.round(completion)}%` : "—"}
              status={hasTasks ? compStatus : "info"}
              {...(hasTasks ? { ring: { pct: completion, status: compStatus, ariaLabel: "タスク完了率" } } : {})}
              hint={taskError ? "取得できませんでした" : hasTasks ? `自分の担当 全 ${taskTotal(segments)} 件` : "—"}
            />
            <KpiTile
              testId="fe2-kpi-freetier"
              icon="shield"
              label="無料枠 最逼迫"
              value={worst ? `${Math.round(worst.pct)}%` : "—"}
              status={worstStatus}
              {...(worst ? { meter: { pct: worst.pct, status: worstStatus, ariaLabel: "無料枠の最逼迫指標" } } : {})}
              hint={
                usageError
                  ? "取得できませんでした"
                  : worst
                    ? worst.label
                    : freeTierUnavailable
                      ? FREE_TIER_UNAVAILABLE_LABEL
                      : "データがありません"
              }
            />
            <KpiTile
              testId="fe2-kpi-unread"
              icon="bell"
              label="未読の通知"
              value={notificationsError ? "—" : String(unread)}
              unit={notificationsError ? undefined : "件"}
              status={unreadStatus}
              hint={notificationsError ? "一部取得できませんでした" : unread > 0 ? "要確認" : "未読はありません"}
            />
            <KpiTile
              testId="fe2-kpi-events"
              icon="calendar"
              label="直近のイベント"
              value={eventsError ? "—" : String(events.length)}
              unit={eventsError ? undefined : "件"}
              status="info"
              hint={eventsError ? "取得できませんでした" : "進行中・予定"}
            />
            <KpiTile
              testId="fe2-kpi-members"
              icon="users"
              label="運営メンバー"
              value={orgMembers !== undefined ? String(orgMembers) : "—"}
              {...(orgMembers !== undefined ? { unit: "名" } : {})}
              status="info"
              hint={membersError ? "取得できませんでした" : orgTeams !== undefined ? `${orgTeams} チーム` : "—"}
            />
          </>
        )}
      </section>

      <div className="fe2-dash-body">
        {/* ── left: visualizations + app launchpad ─────────────────────────────── */}
        <div className="fe2-dash-main">
          <div className="fe2-dash-cards">
          <Card
            testId="fe2-home-usage"
            header={
              <div className="fe2-home-card-head">
                <span className="fe2-stat-label">
                  <Icon name="shield" />
                  無料枠の使用状況
                </span>
                <a href="/usage" className="fe2-home-cardlink" data-testid="fe2-home-usage-all" onClick={go("/usage")}>
                  詳細
                  <Icon name="chevron-right" />
                </a>
              </div>
            }
          >
            {isPending ? (
              <SkeletonLoader lines={4} />
            ) : usageError ? (
              <div role="alert" data-testid="fe2-home-usage-error" className="fe2-inline-error">
                <p>使用状況を取得できませんでした。</p>
                <Button variant="secondary" size="sm" onClick={() => refetch()}>
                  再試行
                </Button>
              </div>
            ) : freeTier.length === 0 ? (
              <p className="fe2-stat-hint">使用状況のデータがありません。</p>
            ) : (
              <ul className="fe2-usage-list">
                {freeTier.map((m) => {
                  if (m.pct === null) {
                    return (
                      <li key={m.key} className="fe2-usage-row" data-testid={`fe2-usage-${m.key}`}>
                        <div className="fe2-usage-top">
                          <span className="fe2-usage-label">{m.label}</span>
                          <span
                            className="fe2-usage-pct"
                            data-testid={`fe2-usage-${m.key}-unavailable`}
                            style={{ color: toCssVarName("color.gray.400") }}
                          >
                            {FREE_TIER_UNAVAILABLE_LABEL}
                          </span>
                        </div>
                      </li>
                    );
                  }
                  const st = usageStatusFromPct(m.pct);
                  const meta = statusMeta(st);
                  return (
                    <li key={m.key} className="fe2-usage-row" data-testid={`fe2-usage-${m.key}`}>
                      <div className="fe2-usage-top">
                        <span className="fe2-usage-label">{m.label}</span>
                        <span className="fe2-usage-pct" style={{ color: toCssVarName(meta.colorPath) }}>
                          {m.pct.toFixed(1)}%
                        </span>
                      </div>
                      <Meter pct={m.pct} status={st} ariaLabel={m.label} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card
            testId="fe2-home-tasks"
            header={
              <div className="fe2-home-card-head">
                <span className="fe2-stat-label">
                  <Icon name="check-square" />
                  タスクの内訳
                </span>
                <a href="/me/tasks" className="fe2-home-cardlink" data-testid="fe2-home-tasks-all" onClick={go("/me/tasks")}>
                  詳細
                  <Icon name="chevron-right" />
                </a>
              </div>
            }
          >
            {isPending ? (
              <SkeletonLoader lines={3} />
            ) : taskError ? (
              <div role="alert" data-testid="fe2-home-tasks-error" className="fe2-inline-error">
                <p>タスクを取得できませんでした。</p>
                <Button variant="secondary" size="sm" onClick={() => refetch()}>
                  再試行
                </Button>
              </div>
            ) : !hasTasks || taskTotal(segments) === 0 ? (
              <p className="fe2-stat-hint">担当しているタスクはありません。</p>
            ) : (
              <SegmentBar segments={segments} testId="fe2-home-task-segbar" />
            )}
          </Card>
          </div>

          <section className="fe2-home-apps" aria-label="機能へ移動">
            <h2 className="fe2-dash-section-title">アプリ</h2>
            <div className="fe2-home-apps-grid" data-testid="fe2-home-apps-grid">
              {APP_TILES.map((tile) => (
                <NavTile
                  key={tile.id}
                  tile={tile}
                  {...(badgeFor(tile.id) !== undefined ? { badge: badgeFor(tile.id) } : {})}
                  {...(onNavigate ? { onNavigate } : {})}
                />
              ))}
            </div>
          </section>
        </div>

        {/* ── right: live BFF panels (unchanged testIds/behavior) ───────────────── */}
        <aside className="fe2-home-side">
          {/* 最近開いた (P3-1): client-side jump-back, above the live panels. */}
          <RecentOpenedCard {...(onNavigate ? { onNavigate } : {})} />
          {/* 定例に参加: Dub から Meet を開くと出席が記録される (対象の定例がある人にだけ出る)。 */}
          <RegularMeetingsCard api={api} />
          <Card
            testId="fe2-home-events"
            header={
              <div className="fe2-home-card-head">
                <span className="fe2-stat-label">
                  <Icon name="calendar" />
                  直近のイベント
                </span>
                <a
                  href="/events"
                  className="fe2-home-cardlink"
                  data-testid="fe2-home-events-all"
                  onClick={go("/events")}
                >
                  すべて見る
                  <Icon name="chevron-right" />
                </a>
              </div>
            }
          >
            {isPending ? (
              <SkeletonLoader lines={3} />
            ) : eventsError ? (
              <div role="alert" data-testid="fe2-home-events-error" className="fe2-inline-error">
                <p>イベントを取得できませんでした。</p>
                <Button variant="secondary" size="sm" onClick={() => refetch()}>
                  再試行
                </Button>
              </div>
            ) : events.length === 0 ? (
              <p className="fe2-stat-hint">予定されているイベントはありません。</p>
            ) : (
              <ul className="fe2-list fe2-home-events-scroll">
                {events.map((ev) => (
                  <li key={ev.id} className="fe2-list-row">
                    <a
                      href="/events"
                      className="fe2-list-link"
                      data-testid={`fe2-home-event-${ev.id}`}
                      title={`${ev.title}を選択してイベントアプリを開く`}
                      onClick={openEvent(ev.id)}
                    >
                      <span className="fe2-list-dot" />
                      <span className="fe2-list-main">
                        <span className="fe2-list-title">{ev.title}</span>
                      </span>
                      <Icon name="chevron-right" />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card
            testId="fe2-home-notifications"
            header={
              <span className="fe2-stat-label">
                <Icon name="bell" />
                未読の通知
              </span>
            }
          >
            {isPending ? (
              <SkeletonLoader lines={2} />
            ) : onOpenNotifications ? (
              // Clickable "通知部分": ALWAYS opens the shared notification dialog —
              // the same modal the header bell opens. A /bff/home *partial* error on
              // the notification aggregate must NOT remove this entry point: it used
              // to fall through to an inline error card, leaving the dialog
              // unreachable from Home (bug: "未読の通知カードを押しても開かない").
              // The dialog fetches the inbox itself via useInbox, so opening it also
              // serves as the retry when the home aggregate is degraded.
              <button
                type="button"
                className="fe2-notif-open"
                data-testid="fe2-home-open-notifications"
                onClick={onOpenNotifications}
                aria-label={
                  notificationsError
                    ? "通知を開く（一部の通知情報を取得できませんでした）"
                    : unread > 0
                      ? `通知を開く（未読 ${unread} 件）`
                      : "通知を開く"
                }
              >
                {notificationsError ? (
                  <span data-testid="fe2-home-notifications-error" className="fe2-stat-hint">
                    通知情報の一部を取得できませんでした。開いて再読み込みできます。
                  </span>
                ) : unread > 0 ? (
                  <span className="fe2-notice-row">
                    <Badge tone="info">未読</Badge>
                    <span data-testid="fe2-home-unread-count">未読 {unread} 件</span>
                  </span>
                ) : (
                  <span data-testid="fe2-home-unread-empty" className="fe2-stat-hint">
                    未読の通知はありません。
                  </span>
                )}
              </button>
            ) : notificationsError ? (
              // Fallback only when there is NO dialog entry point wired (e.g. a
              // context that does not pass onOpenNotifications): inline retry card.
              <div role="alert" data-testid="fe2-home-notifications-error" className="fe2-inline-error">
                <p>通知を取得できませんでした。</p>
                <Button variant="secondary" size="sm" onClick={() => refetch()}>
                  再試行
                </Button>
              </div>
            ) : unread > 0 ? (
              <div className="fe2-notice-row">
                <Badge tone="info">未読</Badge>
                <span data-testid="fe2-home-unread-count">未読 {unread} 件</span>
              </div>
            ) : (
              <p data-testid="fe2-home-unread-empty" className="fe2-stat-hint">
                未読の通知はありません。
              </p>
            )}
          </Card>

          {homeWidgets.length > 0
            ? homeWidgets.map((w) => renderHomeWidget(w.id, w.title, w.Body))
            : null}
        </aside>
      </div>
    </main>
  );
}
