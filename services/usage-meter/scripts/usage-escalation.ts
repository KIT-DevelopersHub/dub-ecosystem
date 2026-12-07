// usage-escalation entrypoint (#902) — run by .github/workflows/usage-escalation.yml.
//   pnpm --filter @dub/usage-meter exec tsx scripts/usage-escalation.ts --rows rows.json [--dry-run]
// --print-sql: print the one read-only SELECT the workflow runs, then exit.
// --rows: `wrangler d1 execute dub-core --remote --json --command "<SNAPSHOT_SQL>"` output
//         (or a plain array of rows). --dry-run prints the Issues instead of posting.
// env: USAGE_ALERT_GH_TOKEN (fine-grained PAT, Issues: write on the alert repo only),
//      USAGE_ALERT_REPO (owner/name, default KIT-DevelopersHub/dub-docs; the public
//      dub-ecosystem is refused).
// No token => exit 0 without filing: admins still get the Worker's in-app notice + mail.
// PUBLIC LOG RULE: dub-ecosystem is public, so stdout/stderr, the Job summary and artifacts
// never carry usage numbers, limits, percentages, item names or level names. The only things
// printed are fixed phrases (see issue.ts for the Issue text itself).
import { readFileSync } from "node:fs";
import { githubRest, runEscalation, SNAPSHOT_SQL, summaryFromHistory, type HistoryRow } from "../src/escalate";
import { resolveAlertRepo } from "../src/playbook";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function parseRows(text: string): HistoryRow[] {
  const json = JSON.parse(text) as unknown;
  if (Array.isArray(json) && json.length > 0 && typeof json[0] === "object" && json[0] !== null && "results" in json[0]) {
    return (json as { results: HistoryRow[] }[]).flatMap((r) => r.results ?? []);
  }
  if (Array.isArray(json)) return json as HistoryRow[];
  throw new Error("--rows: expected wrangler --json output or an array of rows");
}

async function main(): Promise<void> {
  if (process.argv.includes("--print-sql")) {
    process.stdout.write(SNAPSHOT_SQL);
    return;
  }
  const rowsPath = arg("--rows");
  if (!rowsPath) throw new Error("--rows <file> is required");
  const dryRun = process.argv.includes("--dry-run");
  const now = arg("--now") ? new Date(arg("--now")!) : new Date();

  const summary = summaryFromHistory(parseRows(readFileSync(rowsPath, "utf8")), now);

  const token = process.env.USAGE_ALERT_GH_TOKEN?.trim() || null;
  const repo = resolveAlertRepo(process.env.USAGE_ALERT_REPO);
  if (!dryRun && !repo) {
    console.log("USAGE_ALERT_REPO refused (public dub-ecosystem or not owner/name): skipped filing (in-app notice + mail continue)");
    return;
  }
  if (!dryRun && !token) {
    console.log("USAGE_ALERT_GH_TOKEN is not set: skipped filing (in-app notice + mail continue)");
    return;
  }

  const result = await runEscalation(summary, { issues: dryRun ? null : githubRest({ token: token!, repo: repo! }) });
  // The Issue text has no numbers/item names, so a dry run may print it; the result line is a fixed word.
  if (result.action === "planned") console.log(`\n===== ${result.title}\nlabels: ${result.labels.join(", ")}\n\n${result.body}\n`);
  console.log(`result: ${result.action}`);
}

main().catch((err: unknown) => {
  // Never echo the API response body into the public log (it can repeat what we sent).
  console.error(err instanceof Error ? (err.message.split("\n")[0] ?? "failed").slice(0, 200) : "failed");
  process.exit(1);
});
