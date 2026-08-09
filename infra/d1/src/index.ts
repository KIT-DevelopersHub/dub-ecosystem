// @dub/infra-d1 (#28) — D1 schema aggregation, migration pipeline, demo seed.
// Physical migration SQL under infra/d1/migrations/<ns>/ is the single source of
// truth; read here via node:fs (this is a Node-side tool, never bundled into a Worker).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { D1Database } from "@cloudflare/workers-types";
import {
  NAMESPACES,
  type Namespace,
  applyMigrations,
  lintMigration,
  type Migration,
  type LintIssue,
} from "@dub/db";

export { seedScenario } from "../seed/scenarios";
export type { SeedScenarioName, SeedScenarioOptions, SeedHandle, TestUserKey, SeedErrorCode } from "../seed/scenarios";
export { SEED } from "../seed/fixtures";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(HERE, "..", "migrations");

// "dub" has no dir (ledger is created by @dub/db ensureLedger). "chat" is draft
// (excluded from the frozen apply/lint set until 9-C).
const DRAFT_NAMESPACES: ReadonlySet<Namespace> = new Set<Namespace>(["chat"]);
const NO_DIR_NAMESPACES: ReadonlySet<Namespace> = new Set<Namespace>(["dub"]);

export interface NamespaceEntry {
  ns: Namespace;
  ownerUnit: string;
  tables: string[];
  frozen: boolean; // false = draft (chat) / no physical migration (dub)
}

export const NAMESPACE_REGISTRY: readonly NamespaceEntry[] = [
  { ns: "dub", ownerUnit: "@dub/db#22", tables: ["dub_migrations"], frozen: false },
  { ns: "identity", ownerUnit: "identity-roster#3", tables: ["identity_orgs", "identity_users", "identity_org_members", "identity_roles", "identity_role_permissions", "identity_role_assignments"], frozen: true },
  { ns: "event", ownerUnit: "event-service#4", tables: ["event_events", "event_actions"], frozen: true },
  { ns: "task", ownerUnit: "task-service#5", tables: ["task_tasks", "task_dependencies"], frozen: true },
  { ns: "gantt", ownerUnit: "gantt-service#6", tables: ["gantt_view_states"], frozen: true },
  { ns: "notif", ownerUnit: "notification#8", tables: ["notif_notifications", "notif_inbox", "notif_preferences", "notif_deliveries"], frozen: true },
  { ns: "chat", ownerUnit: "chat-service#17", tables: ["chat_channels", "chat_channel_members", "chat_messages", "chat_reactions", "chat_read_states"], frozen: false },
  { ns: "mail", ownerUnit: "mail-gateway#15", tables: ["mail_mailboxes", "mail_send_log", "mail_inbound_seen"], frozen: true },
  { ns: "mailauto", ownerUnit: "mail-automation#16", tables: ["mailauto_rules", "mailauto_templates", "mailauto_decisions", "mailauto_thread_state", "mailauto_rate_counters", "mailauto_settings"], frozen: true },
  { ns: "file_meta", ownerUnit: "file-meta#9", tables: ["file_meta_files", "file_meta_links", "file_meta_tags"], frozen: true },
  { ns: "github", ownerUnit: "github-sync#12", tables: ["github_repos", "github_links", "github_sync_runs", "github_processed_deliveries"], frozen: true },
  { ns: "webhook", ownerUnit: "webhook-ingest#13", tables: ["webhook_deliveries"], frozen: true },
  { ns: "deploy", ownerUnit: "deploy-service#14", tables: ["deploy_sites", "deploy_deployments", "deploy_allowed_zones", "deploy_dns_changes"], frozen: true },
  { ns: "audit", ownerUnit: "audit-log#10", tables: ["audit_logs"], frozen: true },
  { ns: "mobile", ownerUnit: "mobile-bff#31", tables: ["mobile_devices"], frozen: true },
  { ns: "seed", ownerUnit: "infra-d1-seed#28", tables: ["seed_runs"], frozen: true },
];

// Sanity: the registry mirrors @dub/db NAMESPACES exactly (no drift; 16 entries).
if (NAMESPACE_REGISTRY.length !== NAMESPACES.length) {
  throw new Error(`NAMESPACE_REGISTRY (${NAMESPACE_REGISTRY.length}) diverged from NAMESPACES (${NAMESPACES.length})`);
}

/** Read migration files, sorted by NAMESPACES declaration order then id ascending. */
export function collectMigrations(opts?: { includeDraft?: boolean }): Migration[] {
  const includeDraft = opts?.includeDraft ?? false;
  const out: Migration[] = [];
  for (const ns of NAMESPACES) {
    if (NO_DIR_NAMESPACES.has(ns)) continue;
    if (DRAFT_NAMESPACES.has(ns) && !includeDraft) continue;
    const dir = join(MIGRATIONS_DIR, ns);
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      const id = file.replace(/\.sql$/, "");
      out.push({ namespace: ns, id, up: readFileSync(join(dir, file), "utf8") });
    }
  }
  return out;
}

export function lintAll(opts?: { includeDraft?: boolean }): LintIssue[] {
  return collectMigrations(opts).flatMap((m) => lintMigration(m));
}

export async function applyAll(db: D1Database): Promise<{ applied: string[]; skipped: string[]; failed: string[] }> {
  const results = await applyMigrations(db, collectMigrations());
  return {
    applied: results.filter((r) => r.status === "applied").map((r) => `${r.namespace}/${r.id}`),
    skipped: results.filter((r) => r.status === "skipped").map((r) => `${r.namespace}/${r.id}`),
    failed: results.filter((r) => r.status === "failed").map((r) => `${r.namespace}/${r.id}`),
  };
}

export async function verifySchema(db: D1Database): Promise<{ ok: boolean; missingTables: string[] }> {
  const rows = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>();
  const present = new Set((rows.results ?? []).map((r) => r.name));
  const expected = NAMESPACE_REGISTRY.filter((e) => e.frozen).flatMap((e) => e.tables);
  const missingTables = expected.filter((t) => !present.has(t));
  return { ok: missingTables.length === 0, missingTables };
}
