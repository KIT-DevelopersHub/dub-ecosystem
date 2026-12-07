import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { BOT_LOGIN, githubRest, runEscalation, summaryFromHistory, type HistoryRow, type IssuesPort, type OpenIssue } from "../src/escalate";
import { buildIssue, ISSUE_MARKER, ISSUE_TITLE } from "../src/issue";
import { LEVEL_LABEL, LEVEL_PCT } from "../src/escalation";
import { MASTER } from "../src/limits";
import { ALERT_REPO } from "../src/playbook";
import { issueSearchUrl } from "../src/summary";

const NOW = new Date("2026-11-27T12:00:00Z");

function rows(pctRead: number): HistoryRow[] {
  return [
    { provider: "cloudflare", metric_key: "d1_rows_read_day", capture_day: "2026-11-27", captured_at: "2026-11-27T11:00:00Z", used: pctRead * 50_000, pct: pctRead, status: "warn" },
    { provider: "cloudflare", metric_key: "d1_rows_read_day", capture_day: "2026-11-26", captured_at: "2026-11-26T11:00:00Z", used: 1, pct: 0, status: "ok" },
    { provider: "cloudflare", metric_key: "workers_requests_day", capture_day: "2026-11-27", captured_at: "2026-11-27T11:00:00Z", used: 10_000, pct: 10, status: "ok" },
  ];
}

function fakeIssues(open: OpenIssue[] = [], labels: string[] = ["area:usage", "P1"]) {
  const log: string[] = [];
  const posts: { title: string; body: string; labels: string[] }[] = [];
  const port: IssuesPort = {
    async listLabels() { return labels; },
    async listOpen() { return open; },
    async create(title, body, lbls) { log.push(`create ${title} [${lbls.join(",")}]`); posts.push({ title, body, labels: lbls }); open.push({ number: 99, title, body, author: BOT_LOGIN, url: "u" }); return { number: 99, url: "u" }; },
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

  it("files without the labels that do not exist (never creates a label, never fails for it)", async () => {
    const { port, posts } = fakeIssues([], ["P1"]);
    expect(await runEscalation(summaryFromHistory(rows(96), NOW), { issues: port })).toMatchObject({ action: "created" });
    expect(posts[0]!.labels).toEqual(["P1"]);
    const none = fakeIssues([], []);
    await runEscalation(summaryFromHistory(rows(96), NOW), { issues: none.port });
    expect(none.posts[0]!.labels).toEqual([]);
  });

  it("an outsider's Issue with the same title and hidden mark does not stop filing; only the bot's counts", async () => {
    const post = buildIssue();
    const fake: OpenIssue = { number: 7, title: post.title, body: post.body, author: "someone-else", url: "x" };
    const { port, posts } = fakeIssues([fake]);
    expect(await runEscalation(summaryFromHistory(rows(96), NOW), { issues: port })).toMatchObject({ action: "created" });
    expect(posts).toHaveLength(1);
    // the bot's own Issue without our mark / title is not ours either
    const other = fakeIssues([{ number: 8, title: "something else", body: ISSUE_MARKER, author: BOT_LOGIN, url: "y" }]);
    expect(await runEscalation(summaryFromHistory(rows(96), NOW), { issues: other.port })).toMatchObject({ action: "created" });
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

describe("alert repo (this public repo itself, workflow GITHUB_TOKEN)", () => {
  it("the dashboard search link points at dub-ecosystem", () => {
    expect(ALERT_REPO).toBe("KIT-DevelopersHub/dub-ecosystem");
    expect(issueSearchUrl("kv_reads_day")).toMatch(/^https:\/\/github\.com\/KIT-DevelopersHub\/dub-ecosystem\/issues\?q=/);
  });
  it("the workflow uses only its own token: no PAT / repo variable, minimal permissions, wrangler output withheld", () => {
    const wf = readFileSync(new URL("../../../.github/workflows/usage-escalation.yml", import.meta.url), "utf8");
    expect(wf).not.toMatch(/USAGE_ALERT_GH_TOKEN|USAGE_ALERT_REPO|dub-docs/);
    expect(wf).toMatch(/permissions:\n {6}contents: read\n {6}issues: write\n/);
    const code = wf.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
    expect(code.match(/issues: write/g)).toHaveLength(1);
    expect(code).not.toMatch(/write-all|pull-requests|actions: write|id-token/);
    // the Cloudflare key reaches only the wrangler step; both its stdout and stderr go to files
    expect(wf.match(/secrets\.CLOUDFLARE_API_TOKEN/g)).toHaveLength(1);
    expect(wf).toMatch(/usage-rows\.json" 2> "\$RUNNER_TEMP\/usage-rows\.err"/);
  });
  it("the REST adapter reads labels and open Issues (with author) and never creates a label; errors carry the status only", async () => {
    const calls: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url.replace("https://api.github.com/repos/o/r", "")}`);
      if (url.includes("/labels")) return new Response(JSON.stringify([{ name: "P1" }]), { status: 200 });
      if (url.includes("/issues?")) return new Response(JSON.stringify([{ number: 1, title: "t", body: null, html_url: "u", user: { login: BOT_LOGIN } }, { number: 2, title: "pr", body: "", html_url: "u", user: null, pull_request: {} }]), { status: 200 });
      return new Response("secret detail 88%", { status: 403 });
    }) as unknown as typeof fetch;
    const api = githubRest({ token: "t", repo: "o/r", fetch: f });
    expect(await api.listLabels()).toEqual(["P1"]);
    expect(await api.listOpen()).toEqual([{ number: 1, title: "t", body: "", author: BOT_LOGIN, url: "u" }]);
    await expect(api.create("a", "b", [])).rejects.toThrow(/^GitHub POST \/issues: 403$/);
    expect(calls.some((c) => c.startsWith("POST /labels"))).toBe(false);
  });
});
