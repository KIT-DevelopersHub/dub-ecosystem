// An event-scoped assignment works on THAT event only, and only on the 8 event-editing routes.
//
// Caller under test: holds app:events:view + event:read org-wide (so reads pass) and
// app:events:edit + event:write on event X ONLY. The gate's org-wide answer is short of the two
// edit keys on every write route, so it asks identity for just those two on the event the URL
// (or the addressed row) names. Every case below is a way the answer must stay "no".
import { describe, it, expect } from "vitest";
import { createAuthClient } from "@dub/auth-client";
import { createApp } from "../src/app";
import { makeDeps, call, fakeAuthz, fakeEventScopedAuthz, FULL, APP_VIEW, APP_EDIT } from "./harness";
import type { ActionRow, EventRow } from "../src/types";

const ORG = "org_devhub";
const X = "event_x";
const Y = "event_y";

function ev(id: string, over: Partial<EventRow> = {}): EventRow {
  return {
    id,
    orgId: ORG,
    title: "Conf",
    description: null,
    phase: "planning",
    startsAt: null,
    endsAt: null,
    archivedAt: null,
    version: 1,
    createdBy: "user_seed",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...over,
  };
}
function act(id: string, eventId: string): ActionRow {
  return {
    id,
    eventId,
    kind: "task_management",
    title: "Board",
    sortOrder: 1000,
    archivedAt: null,
    version: 1,
    createdBy: "user_seed",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
}

const READ_ONLY_ORG = [APP_VIEW, "event:read"] as const;
const X_EDIT = [APP_EDIT, "event:write"] as const;

function setup(opts: { identityDown?: boolean; perEvent?: Record<string, readonly string[]> } = {}) {
  const fake = fakeEventScopedAuthz(READ_ONLY_ORG, (opts.perEvent ?? { [X]: X_EDIT }) as never, {
    identityDown: opts.identityDown ?? false,
  });
  const deps = makeDeps({ authz: fake.authz, scopedAuthz: fake.scopedAuthz });
  deps.repo.seedEvent(ev(X));
  deps.repo.seedEvent(ev(Y));
  deps.repo.seedAction(act("action_x", X));
  deps.repo.seedAction(act("action_y", Y));
  return { deps, app: createApp(deps), asked: fake.asked };
}

// The 8 routes. `onEvent(id)` builds the request against event `id`; the action routes
// take an action id, so they are built from the event's own action.
type Route = { name: string; req: (eventId: string) => { method: string; path: string; body?: unknown } };
const actionOf = (eventId: string) => (eventId === X ? "action_x" : "action_y");
const ROUTES: Route[] = [
  { name: "PATCH /events/:id", req: (e) => ({ method: "PATCH", path: `/events/${e}`, body: { version: 1, title: "renamed" } }) },
  { name: "PUT details", req: (e) => ({ method: "PUT", path: `/events/${e}/details`, body: { version: 0, data: { memo: "a" } } }) },
  { name: "PUT apps", req: (e) => ({ method: "PUT", path: `/events/${e}/apps`, body: { enabledApps: ["members"] } }) },
  {
    name: "PUT section-layout",
    req: (e) => ({ method: "PUT", path: `/events/${e}/section-layout`, body: { version: 0, data: { order: ["a"], hidden: [] } } }),
  },
  {
    name: "PUT page-layout",
    req: (e) => ({
      method: "PUT",
      path: `/events/${e}/page-layout`,
      body: { version: 0, data: { version: 1, blocks: [], updatedAt: "2026-08-01T00:00:00.000Z" } },
    }),
  },
  { name: "POST actions", req: (e) => ({ method: "POST", path: `/events/${e}/actions`, body: { kind: "task_management", title: "A" } }) },
  { name: "PATCH /actions/:id", req: (e) => ({ method: "PATCH", path: `/actions/${actionOf(e)}`, body: { version: 1, title: "t2" } }) },
  { name: "DELETE /actions/:id", req: (e) => ({ method: "DELETE", path: `/actions/${actionOf(e)}` }) },
];

const send = (app: ReturnType<typeof createApp>, r: ReturnType<Route["req"]>, userId = "user_x") =>
  call(app, r.method, r.path, { userId, ...(r.body !== undefined ? { body: r.body } : {}) });

describe("event-scoped assignment: only that event", () => {
  for (const route of ROUTES) {
    it(`${route.name}: allowed on X, 403 on Y`, async () => {
      const { app } = setup();
      const onX = await send(app, route.req(X));
      expect(onX.status, JSON.stringify(onX.json)).toBeLessThan(300);
      const onY = await send(app, route.req(Y));
      expect(onY.status).toBe(403);
    });

    it(`${route.name}: a person with no assignment on any event gets 403`, async () => {
      const { app } = setup({ perEvent: {} });
      expect((await send(app, route.req(X))).status).toBe(403);
    });

    it(`${route.name}: identity unreachable -> not allowed (5xx), nothing written`, async () => {
      const { app, deps } = setup({ identityDown: true });
      const before = deps.audit.records.length;
      const res = await send(app, route.req(X));
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(deps.audit.records.length).toBe(before);
    });
  }

  it("a body that names X while the URL is Y does not borrow X's grant", async () => {
    const { app } = setup();
    const res = await call(app, "PATCH", `/events/${Y}`, {
      userId: "user_x",
      body: { version: 1, title: "x", eventId: X, id: X, resourceId: X },
    });
    expect(res.status).toBe(403);
    const post = await call(app, "POST", `/events/${Y}/actions`, {
      userId: "user_x",
      body: { kind: "task_management", title: "A", eventId: X },
      query: { eventId: X },
    });
    expect(post.status).toBe(403);
  });

  it("the X URL pointing at a child row of Y does not pass either way", async () => {
    const { app, deps } = setup();
    // A Y action addressed directly: the event is the ROW's (Y), not anything the caller says.
    const res = await call(app, "PATCH", "/actions/action_y", {
      userId: "user_x",
      body: { version: 1, title: "t", eventId: X },
      query: { eventId: X },
    });
    expect(res.status).toBe(403);
    expect((await call(app, "DELETE", "/actions/action_y", { userId: "user_x", query: { eventId: X } })).status).toBe(403);
    // Moving an action to X through the body is not possible (event_id is never taken from it).
    const own = await call(app, "PATCH", "/actions/action_x", { userId: "user_x", body: { version: 1, title: "t", eventId: Y } });
    expect(own.status).toBeLessThan(300);
    expect((await deps.repo.getAction("action_x"))?.eventId).toBe(X);
  });

  it("an action that does not exist, or ids with odd characters, are 403", async () => {
    const { app } = setup();
    expect((await call(app, "PATCH", "/actions/action_missing", { userId: "user_x", body: { version: 1, title: "t" } })).status).toBe(403);
    for (const bad of [`${X}%2F${Y}`, `${X}%2e`, `${X}%20`, `${X}.`]) {
      const res = await call(app, "PATCH", `/events/${bad}`, { userId: "user_x", body: { version: 1, title: "t" } });
      expect(res.status, bad).toBe(403);
    }
  });

  it("read-only routes, new event, archive and digest/run stay closed to an event-only assignment", async () => {
    const { app } = setup();
    expect((await call(app, "POST", "/events", { userId: "user_x", body: { title: "new" } })).status).toBe(403);
    expect((await call(app, "DELETE", `/events/${X}`, { userId: "user_x" })).status).toBe(403);
    expect((await call(app, "POST", `/events/${X}/digest/run`, { userId: "user_x" })).status).toBe(403);
  });

  it("the grant on X does not leak to Y through the cache (X then Y, repeated)", async () => {
    const { app } = setup();
    expect((await send(app, ROUTES[2]!.req(X))).status).toBeLessThan(300);
    expect((await send(app, ROUTES[2]!.req(Y))).status).toBe(403);
    expect((await send(app, ROUTES[2]!.req(X))).status).toBeLessThan(300);
    expect((await send(app, ROUTES[2]!.req(Y))).status).toBe(403);
  });

  it("with the REAL auth-client cache and a fake identity: X allowed, then Y still 403, and X is cached per event", async () => {
    let calls = 0;
    const identity = {
      async fetch(req: Request): Promise<Response> {
        calls++;
        const body = (await req.json()) as { checks: Array<{ permission: string; resourceType?: string; resourceId?: string }> };
        const decisions = body.checks.map((q) => ({
          allowed: q.resourceType === "event" && q.resourceId === X && (X_EDIT as readonly string[]).includes(q.permission),
          evaluatedAt: "2026-08-01T00:00:00.000Z",
          ttlSeconds: 60,
        }));
        return new Response(JSON.stringify({ decisions }), { status: 200, headers: { "content-type": "application/json" } });
      },
    };
    const real = createAuthClient({ identityBinding: identity as never, serviceName: "event-service", mode: "trustedHeader" });
    const fake = fakeEventScopedAuthz(READ_ONLY_ORG, {});
    const deps = makeDeps({ authz: fake.authz, scopedAuthz: real });
    deps.repo.seedEvent(ev(X));
    deps.repo.seedEvent(ev(Y));
    const app = createApp(deps);
    const route = ROUTES[2]!; // PUT apps: the handler also re-asks event:write on the event
    expect((await send(app, route.req(X))).status).toBeLessThan(300);
    expect((await send(app, route.req(Y))).status).toBe(403);
    const afterFirst = calls;
    expect((await send(app, route.req(X))).status).toBeLessThan(300);
    expect((await send(app, route.req(Y))).status).toBe(403);
    expect(calls).toBe(afterFirst); // both answers came from the per-event cache
  });
});

describe("callers who already pass are unchanged", () => {
  it("an org-wide holder passes on every event and triggers NO event-scoped question", async () => {
    const fake = fakeEventScopedAuthz(FULL, {});
    const deps = makeDeps({ authz: fake.authz, scopedAuthz: fake.scopedAuthz });
    deps.repo.seedEvent(ev(X));
    deps.repo.seedEvent(ev(Y));
    deps.repo.seedAction(act("action_x", X));
    deps.repo.seedAction(act("action_y", Y));
    const app = createApp(deps);
    for (const e of [X, Y]) {
      // PATCH only (a forward-only title edit): no phase change, so no scoped event:admin ask.
      expect((await send(app, ROUTES[0]!.req(e))).status).toBeLessThan(300);
    }
    for (const route of ROUTES.slice(1, 6)) {
      const r = await send(app, route.req(Y));
      expect(r.status, route.name).toBeLessThan(300);
    }
    // The only scoped asks are the handler's own (apps -> event:write), never the gate's follow-up.
    expect(fake.asked.every((a) => a.permission === "event:write")).toBe(true);
  });

  it("a gate with no eventScope behaves as before: an event-only holder is refused", async () => {
    // Org-wide-only fake without scoped grants: nothing to fall back on.
    const deps = makeDeps({ ...fakeAuthz(READ_ONLY_ORG as never) });
    deps.repo.seedEvent(ev(X));
    const app = createApp(deps);
    expect((await call(app, "PATCH", `/events/${X}`, { body: { version: 1, title: "t" } })).status).toBe(403);
  });
});
