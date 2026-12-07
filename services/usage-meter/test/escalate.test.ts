import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { runEscalation, summaryFromHistory, type HistoryRow, type IssuesPort, type OpenIssue } from "../src/escalate";
import { buildIssue, ISSUE_TITLE } from "../src/issue";
import { LEVEL_LABEL, LEVEL_PCT } from "../src/escalation";
import { MASTER } from "../src/limits";
import { DEFAULT_ALERT_REPO, resolveAlertRepo } from "../src/playbook";
import { issueSearchUrl } from "../src/summary";

const NOW = new Date("2026-11-27T12:00:00Z");

function rows(pctRead: number): HistoryRow[] {
  return [
    { provider: "cloudflare", metric_key: "d1_rows_read_day", capture_day: "2026-11-27", captured_at: "2026-11-27T11:00:00Z", used: pctRead * 50_000, pct: pctRead, status: "warn" },
    { provider: "cloudflare", metric_key: "d1_rows_read_day", capture_day: "2026-11-26", captured_at: "2026-11-26T11:00:00Z", used: 1, pct: 0, status: "ok" },
    { provider: "cloudflare", metric_key: "workers_requests_day", capture_day: "2026-11-27", captured_at: "2026-11-27T11:00:00Z", used: 10_000, pct: 10, status: "ok" },
  ];
}

function fakeIssues(open: OpenIssue[] = []) {
  const log: string[] = [];
  const posts: { title: string; body: string; labels: string[] }[] = [];
  const port: IssuesPort = {
    async ensureLabel(n) { log.push(`label ${n}`); },
    async listOpen() { return open; },
    async create(title, body, labels) { log.push(`create ${title} [${labels.join(",")}]`); posts.push({ title, body, labels }); open.push({ number: 99, title, body, labels, url: "u" }); return { number: 99, url: "u" }; },
  };
  return { port, log, posts };
}

describe("summaryFromHistory", () => {
  it("takes the latest reading per metric and ignores unknown metric keys", () => {
    const s = summaryFromHistory([...rows(88), { provider: "cloudflare", metric_key: "nope", capture_day: "2026-11-27", captured_at: "2026-11-27T11:00:00Z", used: 1, pct: 1, status: "ok" }], NOW);
    const d1 = s.services.find((x) => x.metricKey === "d1_rows_read_day")!;
    expect(d1.pct).toBe(88);
    expect(d1.level).toBe("act");
    expect(s.capturedAt).toBe("2026-11-27T11:00:00Z");
  });
});

describe("runEscalation", () => {
  it("opens ONE Issue (area:usage + P1) however many items are near their ceiling, then skips while it is open", async () => {
    const { port, log, posts } = fakeIssues();
    const many = [...rows(96), { provider: "cloudflare", metric_key: "workers_requests_day", capture_day: "2026-11-27", captured_at: "2026-11-27T11:30:00Z", used: 90_000, pct: 90, status: "warn" }];
    const summary = summaryFromHistory(many, NOW);
    expect(await runEscalation(summary, { issues: port })).toMatchObject({ action: "created", number: 99 });
    expect(log).toContain(`create ${ISSUE_TITLE} [area:usage,P1]`);
    expect(posts).toHaveLength(1);
    expect(await runEscalation(summary, { issues: port })).toMatchObject({ action: "skipped", number: 99 });
    expect(posts).toHaveLength(1);
  });

  it("does nothing when no item is near its ceiling", async () => {
    const { port, log } = fakeIssues();
    expect(await runEscalation(summaryFromHistory(rows(20), NOW), { issues: port })).toEqual({ action: "none" });
    expect(log).toEqual([]);
  });

  it("renders the Issue in a dry run without touching GitHub", async () => {
    const out = await runEscalation(summaryFromHistory(rows(88), NOW), { issues: null });
    expect(out.action).toBe("planned");
    if (out.action !== "planned") return;
    expect(out.title).toBe(ISSUE_TITLE);
    expect(out.body).toContain("無料枠の上限に近い項目があります");
    expect(out.body).toContain("/usage");
    expect(out.labels).toEqual(["area:usage", "P1"]);
  });

  it("never opens Issues from stale numbers", async () => {
    const old = rows(96).map((r) => ({ ...r, captured_at: "2026-11-20T11:00:00Z" }));
    const { port, log } = fakeIssues();
    expect(await runEscalation(summaryFromHistory(old, NOW), { issues: port })).toEqual({ action: "none" });
    expect(log).toEqual([]);
  });
});

// PUBLIC TEXT RULE: dub-ecosystem is public. Whatever is posted must not reveal usage numbers,
// limits, percentages, item names or level names — whichever item / level triggered it.
describe("public text carries no numbers or item names", () => {
  const names = [...MASTER.flatMap((m) => [m.label, m.metricKey]), ...Object.values(LEVEL_LABEL).filter((l) => l && l !== "対策")]; // "対策で乗り切る" is a choice, not the level name

  it("the Issue title, body, labels and hidden marker are identical whatever the readings are", async () => {
    const texts: string[] = [];
    for (const pct of [72, 88, 96, 130]) {
      const { port, posts } = fakeIssues();
      await runEscalation(summaryFromHistory(rows(pct), NOW), { issues: port });
      texts.push(JSON.stringify(posts));
    }
    expect(new Set(texts).size).toBe(1);
  });

  it("matches none of the forbidden patterns, item names or level cutoffs", () => {
    const post = buildIssue();
    const all = [post.title, post.body, ...post.labels].join("\n");
    // The only digit allowed is the fixed priority label "P1" (same for every level).
    const noLabel = all.replace(/\bP1\b/g, "");
    expect(noLabel).not.toMatch(/\d/); // no usage / limit / count / date
    expect(all).not.toMatch(/%|％/);
    expect(all).not.toMatch(/warn|critical|\bact\b|\bP0\b/i);
    expect(all).not.toMatch(/注意|危険|余裕あり|対策の線/);
    expect(all).not.toMatch(/metric=|level=|day=/);
    for (const n of names) expect(all).not.toContain(n);
    for (const pct of Object.values(LEVEL_PCT)) expect(all).not.toContain(String(pct));
    expect(all.match(/<!--[\s\S]*?-->/g)).toEqual(["<!-- usage-escalation -->"]); // fixed hidden marker
  });

  it("the script and workflow print only fixed phrases (no counts, rows, bodies of readings)", () => {
    const script = readFileSync(new URL("../scripts/usage-escalation.ts", import.meta.url), "utf8");
    const logged = script.match(/console\.(log|error)\([^\n]*/g) ?? [];
    for (const l of logged) expect(l).not.toMatch(/summary|rows|\.pct|\.used|level|metric|escalated|stale=/);
    const wf = readFileSync(new URL("../../../.github/workflows/usage-escalation.yml", import.meta.url), "utf8");
    expect(wf).not.toMatch(/upload-artifact|GITHUB_STEP_SUMMARY|\brows: \$\(/);
  });
});

describe("alert repo (Issues go to a private repo)", () => {
  it("defaults to dub-docs and refuses the public dub-ecosystem or a malformed value", () => {
    expect(resolveAlertRepo(undefined)).toBe(DEFAULT_ALERT_REPO);
    expect(resolveAlertRepo("  ")).toBe("KIT-DevelopersHub/dub-docs");
    expect(resolveAlertRepo("acme/private-ops")).toBe("acme/private-ops");
    expect(resolveAlertRepo("KIT-DevelopersHub/dub-ecosystem")).toBeNull();
    expect(resolveAlertRepo("kit-developershub/DUB-ECOSYSTEM")).toBeNull();
    expect(resolveAlertRepo("https://github.com/x/y")).toBeNull();
  });
  it("the dashboard search link follows USAGE_ALERT_REPO and never points at dub-ecosystem", () => {
    expect(issueSearchUrl("kv_reads_day")).toMatch(/^https:\/\/github\.com\/KIT-DevelopersHub\/dub-docs\/issues\?q=/);
    expect(issueSearchUrl("kv_reads_day", "acme/ops")).toMatch(/^https:\/\/github\.com\/acme\/ops\/issues/);
    expect(issueSearchUrl("kv_reads_day", "KIT-DevelopersHub/dub-ecosystem")).toContain("/dub-docs/");
  });
});
