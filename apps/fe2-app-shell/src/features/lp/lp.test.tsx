// LP管理 → ログ管理(流入ログ) tests.
//
// 目的は「デモで開いたら真っ白/空だった」を二度と起こさないこと。したがって
//   (1) lpRange の純粋関数（期間の閉区間・整形）
//   (2) demo transport が lpApi のワイヤ契約に実データで応答すること
//       (REAL api-client 経由 = 実際のデモ配信と同じ経路)
//   (3) LpVisitLogScreen がそのデータで KPI/内訳/生ログを実描画すること
// の3層を押さえる。(2)(3) が緑なら、デモ URL で空にならないことの裏取りになる。
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { lpInsights } from "@dub/types";
import { createApiClient } from "../../lib/api-client.tsx";
import { createDemoFetch } from "../../lib/demo-seed.tsx";
import { createLpApi, type LpApi } from "./lpApi.tsx";
import { LpApiProvider } from "./LpProvider.tsx";
import { LpVisitLogScreen } from "./LpVisitLogScreen.tsx";
import { niceScale } from "./TrafficLineChart.tsx";
import {
  barPercent,
  customRangeError,
  formatDayLabel,
  formatRangeLabel,
  rangeForDays,
  sharePercent,
  sourceLabel,
  toDayKey,
} from "./lpRange.ts";

// LpTabs は router の useNavigate を使うだけなので、スクリーン単体では spy に差し替える。
const navigateSpy = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigateSpy, useRouter: () => null }));

function demoLpApi(): LpApi {
  return createLpApi(createApiClient({ baseUrl: "https://demo.local", fetchImpl: createDemoFetch() }));
}

function wrap(api: LpApi): JSX.Element {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <LpApiProvider value={api}>
        <LpVisitLogScreen />
      </LpApiProvider>
    </QueryClientProvider>
  );
}

/** 流入URL 側は ログ管理 の表示に関与しないので、スタブは「呼ばれたら落ちる」にしておく
 *  （知らないうちに依存が増えたらテストが気づく）。 */
const linksStubs = {
  listLinks: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  createLink: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  setLinkActive: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  getPublish: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  setPublish: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  getTickets: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  setTicketsEnabled: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  setTicketsCta: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  saveTicketFields: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  createTicketType: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  updateTicketType: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  listTicketOrders: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  exportTicketOrders: async () => new Blob(["x"]),
  approveTicketOrder: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  refundTicketOrder: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  listTicketCoupons: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  createTicketCoupon: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  setTicketCouponActive: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  createTicketPreviewToken: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  getProposals: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  setProposalsEnabled: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  saveProposalFields: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  listProposals: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  setProposalStatus: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  getSiteConfig: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  saveSiteConfigDraft: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  resetSiteConfigDraft: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  publishSiteConfig: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  checkinTicket: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  undoTicketCheckin: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
  listTicketCheckins: () => Promise.reject(new Error("not used by LpVisitLogScreen")),
};

const UNCONFIGURED_SITE = {
  configured: false,
  range: { from: "2026-09-01", to: "2026-09-28" },
  totals: { pageViews: 0, visits: 0 },
  byDay: [],
  byReferrer: [],
};

function emptyApi(): LpApi {
  return {
    ...linksStubs,
    getSiteTraffic: () => Promise.resolve(UNCONFIGURED_SITE),
    getInsights: (q) => Promise.resolve(lpInsights.buildInsights([], q, [])),
    getStats: () =>
      Promise.resolve({
        range: { from: "2026-09-01", to: "2026-09-28" },
        totals: { visits: 0, uniques: 0, botExcluded: 0 },
        bySource: [],
        byDay: [],
        byDevice: [],
      }),
    listVisits: () => Promise.resolve({ items: [], nextCursor: null }),
  };
}

describe("lpRange (pure)", () => {
  it("builds an inclusive day range ending today", () => {
    const now = new Date(2026, 8, 28); // 2026-09-28 local
    expect(rangeForDays(7, now)).toEqual({ from: "2026-09-22", to: "2026-09-28" });
    expect(rangeForDays(30, now).from).toBe("2026-08-30");
  });

  it("keeps a 1-visit bar visible and computes shares", () => {
    expect(barPercent(1, 500)).toBe(2); // 0% に潰れない
    expect(barPercent(5, 0)).toBe(0);
    expect(sharePercent(1, 3)).toBe(33.3);
    expect(sharePercent(1, 0)).toBe(0);
  });

  it("never swallows unknown keys or malformed days", () => {
    expect(sourceLabel("instagram")).toBe("Instagram");
    expect(sourceLabel("tiktok")).toBe("tiktok");
    expect(formatDayLabel("2026-09-28")).toBe("9/28");
    expect(formatDayLabel("garbage")).toBe("garbage");
  });
});

describe("demo transport serves the LP visit wire contract", () => {
  it("returns non-empty stats for the default 30-day range", async () => {
    const api = demoLpApi();
    const range = rangeForDays(30);
    const stats = await api.getStats({ ...range, includeBots: false });

    expect(stats.totals.visits).toBeGreaterThan(0);
    expect(stats.totals.uniques).toBeGreaterThan(0);
    // 再訪を含むので のべ >= 一意。逆なら集計が壊れている。
    expect(stats.totals.visits).toBeGreaterThanOrEqual(stats.totals.uniques);
    expect(stats.bySource.length).toBeGreaterThan(1);
    expect(stats.byDevice.length).toBeGreaterThan(0);
    // 0 件の日も行として残す（30日 = 30行）。
    expect(stats.byDay).toHaveLength(30);
    // bot は除外され、除外件数が報告される。
    expect(stats.totals.botExcluded).toBeGreaterThan(0);
  });

  it("pages raw visits with a working cursor and hides bots", async () => {
    const api = demoLpApi();
    const range = rangeForDays(30);
    const first = await api.listVisits({ ...range, limit: 25 });
    expect(first.items).toHaveLength(25);
    expect(first.nextCursor).toBeTruthy();
    expect(first.items.every((v) => v.device !== "bot")).toBe(true);
    // 新しい順。
    expect(first.items[0]!.occurredAt >= first.items[1]!.occurredAt).toBe(true);

    const second = await api.listVisits({ ...range, limit: 25, cursor: first.nextCursor! });
    expect(second.items.length).toBeGreaterThan(0);
    // ページが重複しない（カーソルが効いている）。
    const ids = new Set(first.items.map((v) => v.id));
    expect(second.items.some((v) => ids.has(v.id))).toBe(false);
  });

  it("is deterministic: two independent loads show the same totals", async () => {
    const range = rangeForDays(7);
    const a = await demoLpApi().getStats({ ...range, includeBots: false });
    const b = await demoLpApi().getStats({ ...range, includeBots: false });
    expect(a.totals).toEqual(b.totals);
  });
});

describe("期間の指定 (pure)", () => {
  it("validates a calendar range: order / future / max 92 days", () => {
    const today = "2026-11-04";
    expect(customRangeError("2026-10-01", "2026-10-31", today)).toBeNull();
    expect(customRangeError("2026-10-01", null, today)).toMatch("選んでください");
    expect(customRangeError("2026-10-31", "2026-10-01", today)).toMatch("前に");
    expect(customRangeError("2026-11-01", "2026-11-05", today)).toMatch("未来");
    expect(customRangeError("2026-08-04", "2026-11-03", today)).toBeNull(); // 92 日
    expect(customRangeError("2026-08-03", "2026-11-03", today)).toMatch("92日間");
  });

  it("labels a range with the year only when it is not this year", () => {
    expect(formatRangeLabel({ from: "2026-09-01", to: "2026-09-30" }, "2026-11-04")).toBe("9/1〜9/30");
    expect(formatRangeLabel({ from: "2025-12-20", to: "2026-01-05" }, "2026-11-04")).toBe("2025/12/20〜2026/1/5");
    expect(formatRangeLabel({ from: "2026-10-01", to: "2026-10-01" }, "2026-11-04")).toBe("10/1");
  });
});

describe("LpVisitLogScreen", () => {
  it("期間を指定: picking dates in the calendar refetches that exact range", async () => {
    const getStats = vi.fn(emptyApi().getStats);
    const listVisits = vi.fn(emptyApi().listVisits);
    render(wrap({ ...emptyApi(), getStats, listVisits }));
    await waitFor(() => expect(screen.getByTestId("fe2-lp-visits-empty")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("fe2-lp-range-custom"));
    const sept = { from: "2026-09-01", to: "2026-09-30" };
    fireEvent.change(screen.getByTestId("fe2-lp-range-from"), { target: { value: sept.from } });
    fireEvent.change(screen.getByTestId("fe2-lp-range-to"), { target: { value: sept.to } });
    await waitFor(() => expect(getStats).toHaveBeenLastCalledWith(expect.objectContaining(sept)));
    expect(listVisits).toHaveBeenLastCalledWith(expect.objectContaining(sept));
    const label = formatRangeLabel(sept, toDayKey(new Date()));
    expect(screen.getByTestId("fe2-lp-range-summary")).toHaveTextContent(label);

    // 不正な期間（開始 > 終了）は取得せず、直前の期間のまま理由を出す。
    const calls = getStats.mock.calls.length;
    fireEvent.change(screen.getByTestId("fe2-lp-range-from"), { target: { value: "2026-10-15" } });
    expect(screen.getByTestId("fe2-lp-range-error")).toHaveTextContent("開始日は終了日より前");
    expect(getStats.mock.calls.length).toBe(calls);
  });

  it("流入元で絞り込み: stats + raw log ask for that source only, the picker keeps all options", async () => {
    const api = demoLpApi();
    const getStats = vi.fn(api.getStats);
    const listVisits = vi.fn(api.listVisits);
    render(wrap({ ...api, getStats, listVisits }));
    await waitFor(() => expect(screen.getByTestId("fe2-lp-visits-body")).toBeInTheDocument());

    const select = (): HTMLSelectElement => screen.getByTestId("fe2-lp-source-filter") as HTMLSelectElement;
    const optionCount = select().options.length;
    expect(optionCount).toBeGreaterThan(2);
    fireEvent.change(select(), { target: { value: "instagram" } });
    await waitFor(() => expect(getStats).toHaveBeenLastCalledWith(expect.objectContaining({ source: "instagram" })));
    expect(listVisits).toHaveBeenLastCalledWith(expect.objectContaining({ source: "instagram" }));
    await waitFor(() => expect(screen.getByTestId("fe2-lp-visits-body")).toBeInTheDocument());
    const table = screen.getByTestId("fe2-lp-visits-table");
    expect(within(table).getAllByText("Instagram").length).toBeGreaterThan(0);
    expect(within(table).queryByText("LINE")).toBeNull();
    expect(select().options.length).toBe(optionCount);
  });

  it("サイト全体: the referrer filter asks for that referrer's totals", async () => {
    // デモの流入元は 2026-10-01 を含む期間にしか出ない。直近90日は今日が 12/30 を過ぎると
    // 10/01 を外れるので、日付だけ固定する（waitFor が使うタイマーは本物のまま）。
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-15T12:00:00"));
    try {
      const api = demoLpApi();
      const getSiteTraffic = vi.fn(api.getSiteTraffic);
      render(wrap({ ...api, getSiteTraffic }));
      fireEvent.click(screen.getByTestId("fe2-lp-range-90"));
      await waitFor(() => expect(screen.getByTestId("fe2-lp-site-body")).toBeInTheDocument());
      fireEvent.change(screen.getByTestId("fe2-lp-site-referrer-filter"), { target: { value: "X (Twitter)" } });
      await waitFor(() =>
        expect(getSiteTraffic).toHaveBeenLastCalledWith(expect.objectContaining({ referrer: "X (Twitter)" })),
      );
      await waitFor(() =>
        expect(within(screen.getByTestId("fe2-lp-site-kpi-pv")).getByText(/X \(Twitter\)/)).toBeInTheDocument(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders KPIs, source breakdown and raw log from the demo transport", async () => {
    render(wrap(demoLpApi()));

    // 読み込み中はスケルトン（空状態と混同させない）。
    expect(screen.getByTestId("fe2-lp-visits-loading")).toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId("fe2-lp-visits-body")).toBeInTheDocument());

    // KPI は「0」や空欄でなく実数値が出る。
    const visitsKpi = screen.getByTestId("fe2-lp-kpi-visits");
    expect(within(visitsKpi).getByText("総訪問(のべ)")).toBeInTheDocument();
    expect(within(visitsKpi).getByText(/^[1-9][\d,]*$/)).toBeInTheDocument();
    expect(screen.getByTestId("fe2-lp-kpi-uniques")).toBeInTheDocument();

    // 流入元別の棒が実際に描画され、代表的な流入元が並ぶ。
    const bars = screen.getAllByTestId("fe2-lp-source-bars")[0]!;
    expect(within(bars).getByText("Instagram")).toBeInTheDocument();

    // 生ログの表に行がある。
    expect(screen.getByTestId("fe2-lp-visits-table")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-lp-visits-more")).toBeInTheDocument();

    // タブ帯（バージョン ⇄ ログ管理）が出ている。
    expect(screen.getByTestId("fe2-lp-tabs")).toBeInTheDocument();
  });

  it("shows the empty state (not a blank screen) when there is no data", async () => {
    render(wrap(emptyApi()));
    await waitFor(() => expect(screen.getByTestId("fe2-lp-visits-empty")).toBeInTheDocument());
    expect(screen.getByText("まだログがありません")).toBeInTheDocument();
  });

  it("shows a retryable error state when the api fails", async () => {
    const failing: LpApi = {
      ...linksStubs,
      getSiteTraffic: () => Promise.reject(new Error("boom")),
      getInsights: () => Promise.reject(new Error("boom")),
      getStats: () => Promise.reject(new Error("boom")),
      listVisits: () => Promise.reject(new Error("boom")),
    };
    render(wrap(failing));
    await waitFor(() => expect(screen.getByTestId("fe2-lp-visits-error")).toBeInTheDocument());
    expect(screen.getByTestId("fe2-lp-site-error")).toBeInTheDocument();
  });
});

describe("サイト全体のアクセス (Cloudflare)", () => {
  it("demo transport answers the real measured numbers", async () => {
    const site = await demoLpApi().getSiteTraffic({ from: "2026-09-28", to: "2026-10-10" });
    expect(site.configured).toBe(true);
    expect(site.byDay).toHaveLength(13);
    expect(site.byDay.find((d) => d.date === "2026-10-01")).toEqual({ date: "2026-10-01", pageViews: 82, visits: 45 });
    expect(site.byReferrer.map((r) => r.label)).toContain("X (Twitter)");
  });

  it("renders PV / 訪問 / referrers / per-day even when the 流入URL log is empty", async () => {
    const api: LpApi = {
      ...emptyApi(),
      getSiteTraffic: () =>
        Promise.resolve({
          configured: true,
          range: { from: "2026-10-01", to: "2026-10-02" },
          totals: { pageViews: 111, visits: 63 },
          byDay: [
            { date: "2026-10-01", pageViews: 82, visits: 45 },
            { date: "2026-10-02", pageViews: 29, visits: 18 },
          ],
          byReferrer: [{ key: "t.co", label: "X (Twitter)", pageViews: 24, visits: 24 }],
        }),
    };
    render(wrap(api));
    await waitFor(() => expect(screen.getByTestId("fe2-lp-site-body")).toBeInTheDocument());
    expect(within(screen.getByTestId("fe2-lp-site-kpi-pv")).getByText("111")).toBeInTheDocument();
    expect(within(screen.getByTestId("fe2-lp-site-referrers")).getByText("X (Twitter)")).toBeInTheDocument();
    expect(within(screen.getByTestId("fe2-lp-site-byday")).getByText("10/1")).toBeInTheDocument();
    expect(screen.getByTestId("fe2-lp-visits-empty")).toBeInTheDocument();

    // 推移の折れ線: 2 系列を古い日→新しい日で描き、キーボードでその日の値を読める。
    const chart = screen.getByTestId("fe2-lp-site-chart");
    expect(within(chart).getByText("PV")).toBeInTheDocument();
    expect(within(chart).getByText("訪問")).toBeInTheDocument();
    const pv = screen.getByTestId("fe2-lp-site-chart-pv").getAttribute("d") ?? "";
    expect(pv.match(/[ML]/g)).toHaveLength(2);
    const plot = within(chart).getByRole("img");
    plot.focus();
    fireEvent.keyDown(plot, { key: "ArrowLeft" });
    const tip = screen.getByTestId("fe2-lp-site-chart-tooltip");
    expect(within(tip).getByText("10/1")).toBeInTheDocument();
    expect(within(tip).getByText("82")).toBeInTheDocument();
    expect(within(tip).getByText("45")).toBeInTheDocument();
  });

  it("rounds the chart's y axis to clean ticks", () => {
    expect(niceScale(82)).toEqual({ top: 100, step: 20 });
    expect(niceScale(0)).toEqual({ top: 5, step: 1 });
    expect(niceScale(9)).toEqual({ top: 10, step: 2 });
  });

  it("says 未設定 instead of showing zeros when Cloudflare is not configured", async () => {
    render(wrap(emptyApi()));
    await waitFor(() => expect(screen.getByTestId("fe2-lp-site-unconfigured")).toBeInTheDocument());
  });
});
