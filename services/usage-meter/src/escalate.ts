// The escalation flow (#902), run by .github/workflows/usage-escalation.yml:
//   usage_snapshot rows (read-only, ~150 rows) -> summary with levels/projection
//   -> if ANY item is at warn/act/critical: open ONE GitHub Issue saying only that some item
//   is near its ceiling (no numbers, no item names: see issue.ts). While it is open, nothing more.
// The GitHub side is a small port so tests run without the network; the real adapter uses
// workflow's own GITHUB_TOKEN against this repo (see scripts/usage-escalation.ts).
import { isEscalated, type HistoryPoint } from "./escalation";
import { buildIssue, ISSUE_MARKER, ISSUE_TITLE_PREFIX } from "./issue";
import { MASTER_BY_KEY } from "./limits";
import { buildSummary } from "./summary";
import type { SnapshotRow, UsageSummary } from "./types";

// ---------------------------------------------------------------------------
// usage_snapshot rows -> summary
// ---------------------------------------------------------------------------

/** One row of the workflow's read (see SNAPSHOT_SQL). */
export interface HistoryRow {
  provider: string;
  metric_key: string;
  capture_day: string;
  captured_at: string;
  used: number | null;
  pct: number | null;
  status: string;
}

/** The workflow's only D1 read: the last 8 days via idx_usage_snapshot_day (~15 x 9 rows). */
export const SNAPSHOT_SQL =
  "SELECT provider, metric_key, capture_day, captured_at, used, pct, status FROM usage_snapshot " +
  "WHERE capture_day >= date('now', '-8 days') AND status != 'unknown'";

/** Latest known reading per metric + earlier readings for the growth projection. */
export function summaryFromHistory(rows: readonly HistoryRow[], now: Date): UsageSummary {
  const latest = new Map<string, HistoryRow>();
  const history = new Map<string, HistoryPoint[]>();
  for (const r of rows) {
    const def = MASTER_BY_KEY.get(r.metric_key);
    if (!def || r.provider !== def.provider) continue;
    const cur = latest.get(r.metric_key);
    if (!cur || r.captured_at > cur.captured_at) latest.set(r.metric_key, r);
    if (r.used !== null) {
      const list = history.get(r.metric_key) ?? [];
      list.push({ day: r.capture_day, used: r.used });
      history.set(r.metric_key, list);
    }
  }
  const snap: SnapshotRow[] = [...latest.values()].map((r) => {
    const def = MASTER_BY_KEY.get(r.metric_key)!;
    return {
      provider: def.provider,
      metric_key: def.metricKey,
      label: def.label,
      used: r.used,
      limit_value: def.limit,
      pct: r.pct,
      unit: def.unit,
      overflow_behavior: def.overflowBehavior,
      status: r.status as SnapshotRow["status"],
      captured_at: r.captured_at,
    };
  });
  const capturedAt = snap.reduce<string | null>((m, r) => (r.captured_at && (!m || r.captured_at > m) ? r.captured_at : m), null);
  return buildSummary(snap, now, capturedAt, history);
}

// ---------------------------------------------------------------------------
// GitHub port
// ---------------------------------------------------------------------------

/** The only author whose Issues count as "ours". The repo is public: anyone can open an Issue
 *  with the same title and hidden mark, which must not stop us from filing. */
export const BOT_LOGIN = "github-actions[bot]";

export interface OpenIssue {
  number: number;
  title: string;
  body: string;
  /** login of the author */
  author: string;
  url: string;
}

export interface IssuesPort {
  /** Names of the labels that already exist. Labels are never created here. */
  listLabels(): Promise<string[]>;
  /** Open Issues (not PRs), newest first, up to a few pages. */
  listOpen(): Promise<OpenIssue[]>;
  create(title: string, body: string, labels: string[]): Promise<{ number: number; url: string }>;
}

export interface GithubRestOptions {
  token: string;
  repo: string; // owner/name
  fetch?: typeof fetch;
}

const MAX_PAGES = 5;

/** GitHub REST adapter (GITHUB_TOKEN of the workflow: issues: write on its own repo). */
export function githubRest(opts: GithubRestOptions): IssuesPort {
  const f = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const base = `https://api.github.com/repos/${opts.repo}`;
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await f(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${opts.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "dub-usage-escalation",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    // Status only: the response body is never put into the (public) log.
    if (!res.ok) throw new Error(`GitHub ${method} ${path.split("?")[0]}: ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    async listLabels() {
      const names: string[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const rows = await call<{ name: string }[]>("GET", `/labels?per_page=100&page=${page}`);
        names.push(...rows.map((r) => r.name));
        if (rows.length < 100) break;
      }
      return names;
    },
    async listOpen() {
      const out: OpenIssue[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const rows = await call<{ number: number; title: string; body: string | null; html_url: string; user: { login: string } | null; pull_request?: unknown }[]>(
          "GET",
          `/issues?state=open&per_page=100&page=${page}`,
        );
        for (const r of rows) {
          if (r.pull_request) continue;
          out.push({ number: r.number, title: r.title, body: r.body ?? "", author: r.user?.login ?? "", url: r.html_url });
        }
        if (rows.length < 100) break;
      }
      return out;
    },
    async create(title, body, labels) {
      const r = await call<{ number: number; html_url: string }>("POST", "/issues", { title, body, labels });
      return { number: r.number, url: r.html_url };
    },
  };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/** What the run did. Deliberately carries nothing about which item or how close. */
export type EscalationAction =
  | { action: "none" }
  | { action: "created"; number: number; url: string }
  | { action: "skipped"; number: number; reason: string }
  | { action: "planned"; title: string; body: string; labels: string[] };

export interface RunEscalationOptions {
  /** null = dry run: render what would be posted, call nothing on GitHub. */
  issues: IssuesPort | null;
}

export async function runEscalation(summary: UsageSummary, opts: RunEscalationOptions): Promise<EscalationAction> {
  // Old numbers must not open Issues; the Worker already mails "collection stopped".
  if (summary.stale || !summary.services.some((s) => isEscalated(s.level))) return { action: "none" };

  const post = buildIssue();
  if (!opts.issues) return { action: "planned", ...post };

  // Only OUR Issue counts: authored by github-actions[bot], with the title prefix and the hidden mark.
  const existing = (await opts.issues.listOpen()).find(
    (i) => i.author === BOT_LOGIN && i.title.startsWith(ISSUE_TITLE_PREFIX) && i.body.includes(ISSUE_MARKER),
  );
  if (existing) return { action: "skipped", number: existing.number, reason: "an escalation Issue is already open" };
  // Labels are never created: a label that does not exist in this repo is left off (the Issue
  // is still filed; a missing label must not make filing fail with 422).
  const have = new Set(await opts.issues.listLabels().catch(() => [] as string[]));
  const labels = post.labels.filter((l) => have.has(l));
  const created = await opts.issues.create(post.title, post.body, labels);
  return { action: "created", ...created };
}
