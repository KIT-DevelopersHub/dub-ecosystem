// infra #27 — wave deploy order. Service Bindings require the target Worker to
// exist, so we deploy from dependency leaves outward. api-gateway is last.
// The literal DEPLOY_ORDER is the snapshot the topo generator must reproduce.

export const DEPLOY_ORDER: readonly (readonly string[])[] = [
  // wave 1: no service-binding deps (leaves)
  ["services/identity-roster", "services/gantt-calc"],
  // wave 2: depend only on identity (authz/check)
  [
    "services/auth",
    "services/audit-log",
    "services/event",
    "services/task",
    "services/file-meta",
    "services/drive-proxy",
    "services/webhook-ingest",
    "services/deploy",
    "services/mail-gateway",
  ],
  // wave 3: depend on wave-2 services
  ["services/gantt", "services/notification", "services/github-sync", "services/mail-automation"],
  // wave 4: single entrypoint, binds to everything
  ["services/api-gateway"],
  // wave 5: clients (Workers static assets)
  ["apps/public-pages", "apps/admin-spa"],
] as const;

export interface UnitDependency {
  dir: string; // repo-relative, e.g. "services/task"
  deployable: boolean;
  dependsOn: string[]; // dirs this unit binds to (Service Bindings)
}

export interface TopoResult {
  waves: string[][];
  cycles: string[][]; // members of any residual cycle (require 2-pass deploy)
}

/**
 * Kahn topological sort into waves. Within a wave, order is stable; across waves,
 * sequential. Non-deployable units are excluded. Residual cycles are reported so
 * deploy.ts can 2-pass them (--break-cycles).
 */
export function topoWaves(units: readonly UnitDependency[]): TopoResult {
  const deployable = units.filter((u) => u.deployable);
  const known = new Set(deployable.map((u) => u.dir));
  const indeg = new Map<string, number>();
  const edges = new Map<string, string[]>(); // dep -> dependents

  for (const u of deployable) {
    indeg.set(u.dir, 0);
    edges.set(u.dir, []);
  }
  for (const u of deployable) {
    for (const dep of u.dependsOn) {
      if (!known.has(dep)) continue; // binding to a non-deployable unit is ignored
      indeg.set(u.dir, (indeg.get(u.dir) ?? 0) + 1);
      edges.get(dep)!.push(u.dir);
    }
  }

  const waves: string[][] = [];
  let frontier = [...indeg.entries()].filter(([, d]) => d === 0).map(([k]) => k).sort();
  const placed = new Set<string>();

  while (frontier.length > 0) {
    waves.push([...frontier]);
    const next: string[] = [];
    for (const node of frontier) {
      placed.add(node);
      for (const dependent of edges.get(node) ?? []) {
        indeg.set(dependent, (indeg.get(dependent) ?? 0) - 1);
        if (indeg.get(dependent) === 0) next.push(dependent);
      }
    }
    frontier = next.sort();
  }

  const cycles = deployable.map((u) => u.dir).filter((d) => !placed.has(d));
  return { waves, cycles: cycles.length > 0 ? [cycles] : [] };
}
