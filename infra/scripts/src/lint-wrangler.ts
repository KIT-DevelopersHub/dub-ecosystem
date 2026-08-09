// infra #27 — wrangler config lint (pure functions over parsed config objects so
// they are unit-testable without fs). CI wraps these with a file walker.

import { CLOUDFLARE_ACCOUNT_ID, isServiceBindingName } from "./naming-registry";

export interface WranglerServiceEntry {
  binding: string;
  service: string;
}
export interface WranglerConfig {
  name?: string;
  account_id?: string;
  workers_dev?: boolean;
  main?: string;
  d1_databases?: { binding: string; database_name: string }[];
  services?: WranglerServiceEntry[];
  unsafe?: { bindings?: { name: string; type: string }[] };
}

export interface LintIssue {
  file: string;
  rule: string;
  message: string;
}

// unsafe binding types permitted via allowlist (CF-native rate limiting).
const UNSAFE_ALLOWLIST = new Set(["ratelimit"]);
const WORKER_NAME_RE = /^dub-[a-z0-9-]+$/;

/** Lint a single parsed wrangler config against the frozen template contract. */
export function lintWranglerConfig(file: string, cfg: WranglerConfig): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (rule: string, message: string) => issues.push({ file, rule, message });

  if (cfg.account_id !== CLOUDFLARE_ACCOUNT_ID) {
    add("account-id", `account_id must be the frozen value, got "${cfg.account_id ?? "(missing)"}"`);
  }
  if (cfg.workers_dev === true) add("workers-dev", "workers_dev must be false/absent");
  if (!cfg.name || !WORKER_NAME_RE.test(cfg.name)) {
    add("worker-name", `name must match dub-* (got "${cfg.name ?? "(missing)"}")`);
  }

  // D1 check is conditional: only if a d1_databases section exists.
  for (const d1 of cfg.d1_databases ?? []) {
    if (d1.binding !== "DB") add("d1-binding", `D1 binding must be "DB" (got "${d1.binding}")`);
    if (!/^dub-core(-preview)?$/.test(d1.database_name)) {
      add("d1-name", `D1 database_name must be dub-core[-preview] (got "${d1.database_name}")`);
    }
  }

  for (const s of cfg.services ?? []) {
    if (!isServiceBindingName(s.binding)) {
      add("svc-binding", `unregistered service binding name "${s.binding}"`);
    }
  }

  for (const u of cfg.unsafe?.bindings ?? []) {
    if (!UNSAFE_ALLOWLIST.has(u.type)) {
      add("unsafe-binding", `unsafe binding type "${u.type}" is not on the allowlist`);
    }
  }

  return issues;
}

/**
 * lint:boundaries partial — services/ must not contain *.sql (physical migrations
 * live in infra/d1/migrations/<ns>/). Feed a list of repo-relative paths.
 */
export function lintServiceSqlFiles(paths: readonly string[]): LintIssue[] {
  return paths
    .filter((p) => p.startsWith("services/") && p.toLowerCase().endsWith(".sql"))
    .map((p) => ({ file: p, rule: "services-no-sql", message: "*.sql not allowed under services/ (use infra/d1/migrations/<ns>/)" }));
}

/** lint:boundaries partial — detect raw() DDL escape-hatch misuse in source text. */
const RAW_DDL_RE = /\.raw\(\)[\s\S]{0,120}?(create|alter|drop|truncate)\s/i;
export function lintRawDdl(file: string, source: string): LintIssue[] {
  return RAW_DDL_RE.test(source)
    ? [{ file, rule: "raw-ddl", message: "raw() used near a DDL statement; runtime DDL is forbidden" }]
    : [];
}

export function isLintClean(issues: readonly LintIssue[]): boolean {
  return issues.length === 0;
}
