// App-oriented grouping for the role permission matrix (display-only, MECE).
//
// The RBAC catalog (@dub/types PERMISSION_CATALOG) is a frozen wire contract: no key,
// effect, `domain` or `dangerous` flag is changed here. What this module changes is only
// how the SAME entries are laid out in FE7's editor. The old matrix showed two disjoint
// worlds — a per-app "アプリのアクセス権" block (domain "app": 有効化 + 閲覧/編集) AND, floating
// separately, one flat section per capability domain (イベント / タスク / メール …). The same
// app therefore appeared twice (its access toggle up in the app block, its fine-grained
// permissions down in a domain section), which reads as "混在していて分かりにくい".
//
// groupByApp folds both worlds into ONE group per launcher app, driven by the app registry
// (@dub/types APP_MANIFEST — the single source of truth that already binds each app to the
// catalog `domain` it governs). Each group carries that app's access row(s) AND its
// domain's capability permissions nested underneath. Domains that back NO launcher app
// (file / infra / audit / github / webhook — cross-cutting/system surfaces) collect into a
// single explicit 「共通・システム連携」 group. Every non-"app" catalog entry lands in exactly
// one group (MECE), and any FUTURE unmapped domain falls into 共通 automatically rather than
// vanishing. Adding a new app to APP_MANIFEST makes a new group appear on its own.
import { appRegistry } from "@dub/types";
import type { CatalogEntry } from "./permissionMatrix";
import { appAccessRows, type AppAccessRow } from "./appAccessMatrix";
import { domainLabel } from "./permissionLabels";

export interface AppGroup {
  /** Group id: the backing catalog `domain`, or COMMON_GROUP_ID for the system bucket. */
  id: string;
  /** Japanese heading (launcher label for single-app groups, combined label otherwise). */
  label: string;
  /** Per-app access rows in this group (launcher order). Empty for the 共通 group. */
  apps: AppAccessRow[];
  /** Fine-grained capability permissions for this group's domain(s), in catalog order. */
  entries: CatalogEntry[];
  /** True for the trailing cross-cutting/system group (no member-facing launcher app). */
  isCommon: boolean;
}

// Domains backing MORE THAN ONE launcher app get a combined heading (a single app's label
// would be misleading). Single-app domains inherit the app's own launcher tile label so the
// group name matches what a member sees in the launcher.
const COMBINED_GROUP_LABELS: Record<string, string> = {
  task: "タスク・ガント", // マイタスク + ガントチャート
  identity: "名簿・ロール管理", // 運営メンバー + 参加届 + ロール管理
};

export const COMMON_GROUP_ID = "common";
export const COMMON_GROUP_LABEL = "共通・システム連携";

/**
 * Re-fold the catalog into app-oriented groups (launcher order), then a trailing
 * 共通・システム group for capability domains that back no launcher app. Pure + total:
 * every non-"app" entry appears in exactly one group.
 */
export function groupByApp(catalog: readonly CatalogEntry[]): AppGroup[] {
  const rows = appAccessRows(); // AppAccessRow[] in APP_MANIFEST (launcher) order; id == app id
  const rowById = new Map(rows.map((r) => [r.id, r]));

  // Capability entries = everything EXCEPT the per-app access tier (domain "app"),
  // bucketed by their catalog domain (preserving catalog order within each domain).
  const capByDomain = new Map<string, CatalogEntry[]>();
  for (const e of catalog) {
    if (e.domain === "app") continue;
    const bucket = capByDomain.get(e.domain);
    if (bucket) bucket.push(e);
    else capByDomain.set(e.domain, [e]);
  }

  // Bucket launcher apps by the domain they govern (APP_MANIFEST.domain), first-seen order.
  const domainOrder: string[] = [];
  const appsByDomain = new Map<string, AppAccessRow[]>();
  const claimedDomains = new Set<string>();
  for (const app of appRegistry.APP_MANIFEST) {
    const dom = app.domain;
    claimedDomains.add(dom);
    let apps = appsByDomain.get(dom);
    if (!apps) {
      apps = [];
      appsByDomain.set(dom, apps);
      domainOrder.push(dom);
    }
    const row = rowById.get(app.id);
    if (row) apps.push(row);
  }

  const groups: AppGroup[] = [];
  for (const dom of domainOrder) {
    const apps = appsByDomain.get(dom)!;
    const entries = capByDomain.get(dom) ?? [];
    const label = COMBINED_GROUP_LABELS[dom] ?? (apps.length === 1 ? apps[0]!.label : domainLabel(dom));
    groups.push({ id: dom, label, apps, entries, isCommon: false });
  }

  // Catch-all: capability domains not claimed by any app (file/infra/audit/github/webhook,
  // plus any future unmapped domain) → one explicit 共通・システム group. Guarantees MECE.
  const rest: CatalogEntry[] = [];
  for (const e of catalog) {
    if (e.domain === "app") continue;
    if (claimedDomains.has(e.domain)) continue;
    rest.push(e);
  }
  if (rest.length > 0) {
    groups.push({ id: COMMON_GROUP_ID, label: COMMON_GROUP_LABEL, apps: [], entries: rest, isCommon: true });
  }
  return groups;
}
