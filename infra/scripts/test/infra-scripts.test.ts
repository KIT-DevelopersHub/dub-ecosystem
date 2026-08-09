import { describe, it, expect } from "vitest";
import { NAMESPACES } from "@dub/db";
import {
  WORKER_NAMES,
  SERVICE_BINDINGS,
  SERVICE_BINDING_TARGET,
  CLOUDFLARE_ACCOUNT_ID,
  isServiceBindingName,
  isWorkerName,
} from "../src/naming-registry";
import { DEPLOY_ORDER, topoWaves, type UnitDependency } from "../src/deploy-order";
import { lintWranglerConfig, lintServiceSqlFiles, lintRawDdl, isLintClean } from "../src/lint-wrangler";

describe("naming-registry", () => {
  it("every SVC_ binding maps to a known dub-* worker", () => {
    for (const b of SERVICE_BINDINGS) {
      const target = SERVICE_BINDING_TARGET[b];
      expect(isWorkerName(target)).toBe(true);
    }
  });
  it("worker names all use the dub- prefix", () => {
    for (const name of Object.values(WORKER_NAMES)) expect(name.startsWith("dub-")).toBe(true);
  });
  it("isServiceBindingName guards the union", () => {
    expect(isServiceBindingName("SVC_TASK")).toBe(true);
    expect(isServiceBindingName("SVC_NOPE")).toBe(false);
  });
  it("NAMESPACES from @dub/db is the frozen 16", () => {
    expect(NAMESPACES.length).toBe(16);
  });
});

describe("deploy-order topo", () => {
  const units: UnitDependency[] = [
    { dir: "services/identity-roster", deployable: true, dependsOn: [] },
    { dir: "services/task", deployable: true, dependsOn: ["services/identity-roster"] },
    { dir: "services/event", deployable: true, dependsOn: ["services/identity-roster"] },
    { dir: "services/gantt", deployable: true, dependsOn: ["services/task", "services/event"] },
    { dir: "services/api-gateway", deployable: true, dependsOn: ["services/task", "services/event", "services/identity-roster", "services/gantt"] },
    { dir: "services/mobile-bff", deployable: false, dependsOn: ["services/task"] },
  ];

  it("orders leaves first and entrypoint last, no cycles", () => {
    const { waves, cycles } = topoWaves(units);
    expect(cycles).toEqual([]);
    expect(waves[0]).toContain("services/identity-roster");
    const flat = waves.flat();
    expect(flat).not.toContain("services/mobile-bff"); // non-deployable excluded
    expect(flat[flat.length - 1]).toBe("services/api-gateway");
  });

  it("detects a residual cycle", () => {
    const cyclic: UnitDependency[] = [
      { dir: "a", deployable: true, dependsOn: ["b"] },
      { dir: "b", deployable: true, dependsOn: ["a"] },
    ];
    const { cycles } = topoWaves(cyclic);
    expect(cycles.length).toBe(1);
    expect(cycles[0]!.sort()).toEqual(["a", "b"]);
  });

  it("DEPLOY_ORDER snapshot ends with the gateway wave", () => {
    const last = DEPLOY_ORDER[DEPLOY_ORDER.length - 2]; // wave 4 (wave 5 = apps)
    expect(last).toEqual(["services/api-gateway"]);
  });
});

describe("lint-wrangler", () => {
  const good = {
    name: "dub-task",
    account_id: CLOUDFLARE_ACCOUNT_ID,
    workers_dev: false,
    d1_databases: [{ binding: "DB", database_name: "dub-core" }],
    services: [{ binding: "SVC_IDENTITY", service: "dub-identity-roster" }],
  };

  it("passes the frozen template", () => {
    expect(isLintClean(lintWranglerConfig("services/task/wrangler.jsonc", good))).toBe(true);
  });

  it("fails account_id / workers_dev / bad name / bad binding / unsafe", () => {
    const issues = lintWranglerConfig("x", {
      name: "task",
      account_id: "deadbeef",
      workers_dev: true,
      d1_databases: [{ binding: "MYDB", database_name: "other" }],
      services: [{ binding: "SVC_NOPE", service: "x" }],
      unsafe: { bindings: [{ name: "X", type: "wasm" }] },
    });
    const rules = issues.map((i) => i.rule);
    expect(rules).toContain("account-id");
    expect(rules).toContain("workers-dev");
    expect(rules).toContain("worker-name");
    expect(rules).toContain("d1-binding");
    expect(rules).toContain("svc-binding");
    expect(rules).toContain("unsafe-binding");
  });

  it("allows the ratelimit unsafe binding", () => {
    const issues = lintWranglerConfig("x", { ...good, unsafe: { bindings: [{ name: "RATE_LIMITER", type: "ratelimit" }] } });
    expect(issues.filter((i) => i.rule === "unsafe-binding")).toEqual([]);
  });

  it("flags *.sql under services/ and raw() DDL", () => {
    expect(lintServiceSqlFiles(["services/task/0001.sql", "infra/d1/migrations/task/0001_init.sql"]).length).toBe(1);
    expect(lintRawDdl("f.ts", 'db.raw().prepare("CREATE TABLE x (id TEXT)")').length).toBe(1);
    expect(lintRawDdl("f.ts", "db.first('SELECT 1')").length).toBe(0);
  });
});
