// T-1023: the Mac mini AI agent socket passes through the gateway to event-service —
// WebSocket upgrade only, identity headers dropped, the bearer secret left for event-service.
import { describe, it, expect } from "vitest";
import { createApp } from "../src/app";
import { agentForwardHeaders } from "../src/handlers/agent-digest-ws";
import { execCtx, fakeBinding, makeEnv } from "./helpers";

const WS_HEADERS = {
  Upgrade: "websocket",
  Connection: "Upgrade",
  "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
  "Sec-WebSocket-Version": "13",
  Authorization: "Bearer agent-secret",
};

function eventBinding() {
  return fakeBinding(() => new Response("relayed", { status: 200 }));
}

describe("GET /agent/event-digest/ws (Mac mini agent socket)", () => {
  it("forwards a WebSocket upgrade to SVC_EVENT on the same path, with no session needed", async () => {
    const event = eventBinding();
    const res = await createApp().fetch(
      new Request("https://api.example/agent/event-digest/ws", { headers: WS_HEADERS }),
      makeEnv({ SVC_EVENT: event.fetcher }),
      execCtx,
    );
    expect(res.status).toBe(200);
    expect(event.requests).toHaveLength(1);
    const fwd = event.requests[0]!;
    expect(new URL(fwd.url).pathname).toBe("/agent/event-digest/ws");
    expect(fwd.method).toBe("GET");
    expect(fwd.headers.get("upgrade")).toBe("websocket");
    expect(fwd.headers.get("authorization")).toBe("Bearer agent-secret");
    expect(fwd.headers.get("sec-websocket-key")).toBe("dGhlIHNhbXBsZSBub25jZQ==");
  });

  it("drops every identity header the caller sends (x-dub-*, x-user*, cookie)", async () => {
    const event = eventBinding();
    await createApp().fetch(
      new Request("https://api.example/agent/event-digest/ws", {
        headers: {
          ...WS_HEADERS,
          "x-dub-user-id": "usr_admin",
          "x-dub-internal": "1",
          "x-dub-caller": "identity",
          "x-user": "usr_admin",
          "x-user-id": "usr_admin",
          cookie: "dub_session=stolen",
          "x-forwarded-for": "1.2.3.4",
        },
      }),
      makeEnv({ SVC_EVENT: event.fetcher }),
      execCtx,
    );
    const names = [...event.requests[0]!.headers.keys()].map((k) => k.toLowerCase()).sort();
    expect(names).toEqual(["authorization", "connection", "sec-websocket-key", "sec-websocket-version", "upgrade"]);
  });

  it("404s a plain GET (not an upgrade) and never reaches event-service", async () => {
    const event = eventBinding();
    const res = await createApp().fetch(
      new Request("https://api.example/agent/event-digest/ws", { headers: { Authorization: "Bearer agent-secret" } }),
      makeEnv({ SVC_EVENT: event.fetcher }),
      execCtx,
    );
    expect(res.status).toBe(404);
    expect(event.requests).toHaveLength(0);
  });

  it("passes event-service's refusal through unchanged (wrong secret / flag OFF)", async () => {
    const event = fakeBinding(() => new Response("unauthorized", { status: 401 }));
    const res = await createApp().fetch(
      new Request("https://api.example/agent/event-digest/ws", { headers: { ...WS_HEADERS, Authorization: "Bearer wrong" } }),
      makeEnv({ SVC_EVENT: event.fetcher }),
      execCtx,
    );
    expect(res.status).toBe(401);
  });

  it("other paths near it are not opened (no WebSocket under /api/v1, no sibling paths)", async () => {
    const event = eventBinding();
    const env = makeEnv({ SVC_EVENT: event.fetcher });
    for (const path of ["/agent/event-digest/ws/x", "/agent/other/ws", "/api/v1/agent/event-digest/ws"]) {
      const res = await createApp().fetch(new Request(`https://api.example${path}`, { headers: WS_HEADERS }), env, execCtx);
      expect(res.status, path).not.toBe(200);
    }
    expect(event.requests).toHaveLength(0);
  });

  it("agentForwardHeaders is an allow-list", () => {
    const h = agentForwardHeaders(new Headers({ ...WS_HEADERS, "Sec-WebSocket-Protocol": "p", "x-anything": "1", host: "evil" }));
    expect([...h.keys()].sort()).toEqual([
      "authorization",
      "connection",
      "sec-websocket-key",
      "sec-websocket-protocol",
      "sec-websocket-version",
      "upgrade",
    ]);
  });
});
