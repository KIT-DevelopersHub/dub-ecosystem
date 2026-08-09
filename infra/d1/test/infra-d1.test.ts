import { describe, it, expect } from "vitest";
import { NAMESPACES, isLintClean } from "@dub/db";
import { isDubError } from "@dub/errors";
import {
  NAMESPACE_REGISTRY,
  collectMigrations,
  lintAll,
  applyAll,
  verifySchema,
  seedScenario,
  SEED,
} from "../src/index";
import { createFakeD1 } from "./fake-d1";

describe("NAMESPACE_REGISTRY", () => {
  it("mirrors @dub/db NAMESPACES (16, same set)", () => {
    expect(NAMESPACE_REGISTRY.length).toBe(NAMESPACES.length);
    expect(NAMESPACE_REGISTRY.map((e) => e.ns).sort()).toEqual([...NAMESPACES].sort());
  });
});

describe("migrations", () => {
  it("collects frozen migrations (chat draft + dub excluded)", () => {
    const ms = collectMigrations();
    const nss = ms.map((m) => m.namespace);
    expect(nss).not.toContain("chat");
    expect(nss).not.toContain("dub");
    expect(nss).toContain("identity");
    expect(nss).toContain("seed");
  });

  it("lintAll has zero error-level issues", () => {
    const issues = lintAll();
    const errors = issues.filter((i) => i.level === "error");
    expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
    expect(isLintClean(issues)).toBe(true);
  });

  it("draft chat lints clean too (when included)", () => {
    expect(isLintClean(lintAll({ includeDraft: true }))).toBe(true);
  });

  it("applyAll creates all frozen tables; verifySchema ok; 2nd apply is all skipped", async () => {
    const { d1 } = createFakeD1();
    const first = await applyAll(d1);
    expect(first.failed).toEqual([]);
    expect(first.applied.length).toBeGreaterThan(0);
    const v = await verifySchema(d1);
    expect(v.missingTables).toEqual([]);
    expect(v.ok).toBe(true);
    const second = await applyAll(d1);
    expect(second.applied).toEqual([]);
    expect(second.skipped.length).toBeGreaterThan(0);
  });
});

describe("seedScenario", () => {
  async function freshDb() {
    const fake = createFakeD1();
    await applyAll(fake.d1);
    return fake;
  }

  it("conference-demo inserts rows, is idempotent, records seed_runs", async () => {
    const fake = await freshDb();
    const h1 = await seedScenario(fake.d1, "conference-demo");
    expect(h1.runId).toBe("fixed");
    expect(h1.inserted).toBeGreaterThan(0);
    const usersAfter1 = fake.dump("identity_users").length;
    const h2 = await seedScenario(fake.d1, "conference-demo");
    expect(fake.dump("identity_users").length).toBe(usersAfter1); // no dupes
    expect(h2.inserted).toBe(h1.inserted);
    // SEED ids present
    const ids = fake.dump("identity_users").map((r) => r["id"]);
    expect(ids).toContain(SEED.users.admin.id);
    expect(fake.dump("seed_runs").length).toBeGreaterThan(0);
  });

  it("rbac-matrix adds the outsider org + user (S6 negative prerequisites)", async () => {
    const fake = await freshDb();
    await seedScenario(fake.d1, "rbac-matrix");
    const orgIds = fake.dump("identity_orgs").map((r) => r["id"]);
    expect(orgIds).toContain(SEED.orgs.outsider.id);
    const userIds = fake.dump("identity_users").map((r) => r["id"]);
    expect(userIds).toContain(SEED.users.outsider.id);
  });

  it("minimal seeds users but no event", async () => {
    const fake = await freshDb();
    await seedScenario(fake.d1, "minimal");
    expect(fake.dump("identity_users").length).toBeGreaterThan(0);
    expect(fake.dump("event_events").length).toBe(0);
  });

  it("prod db name is refused (SEED_ENV_FORBIDDEN)", async () => {
    const fake = await freshDb();
    await expect(seedScenario(fake.d1, "minimal", { databaseName: "dub-core" })).rejects.toSatisfy(
      (e: unknown) => isDubError(e) && e.code === "SEED_ENV_FORBIDDEN",
    );
  });

  it("cleanup removes the rows it inserted", async () => {
    const fake = await freshDb();
    const h = await seedScenario(fake.d1, "conference-demo");
    expect(fake.dump("identity_users").length).toBeGreaterThan(0);
    await h.cleanup();
    expect(fake.dump("identity_users").length).toBe(0);
    expect(fake.dump("event_events").length).toBe(0);
    expect(fake.dump("task_tasks").length).toBe(0);
  });

  it("isolate=true suffixes ids so parallel runs don't collide", async () => {
    const fake = await freshDb();
    const a = await seedScenario(fake.d1, "minimal", { isolate: true });
    const b = await seedScenario(fake.d1, "minimal", { isolate: true });
    expect(a.runId).not.toBe("fixed");
    expect(a.runId).not.toBe(b.runId);
    // both runs coexist: 3 users each = 6 distinct rows
    expect(fake.dump("identity_users").length).toBe(6);
    await a.cleanup();
    expect(fake.dump("identity_users").length).toBe(3);
  });
});
