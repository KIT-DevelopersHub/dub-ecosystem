// GET /agent/event-digest/ws — the ONE WebSocket the gateway lets through (T-1023).
//
// The Mac mini AI agent (tools/event-digest-agent/agent.mjs) dials OUT to this path and
// keeps the socket open; event-service's EventDigestHub relays AI questions over it.
// event-service is workers_dev=false and must stay unreachable except through the
// gateway, so the gateway passes this single path through to SVC_EVENT.
//
// What the gateway does here, and nothing more:
//   - only a WebSocket upgrade on exactly this path (anything else -> 404)
//   - builds the forwarded headers from an ALLOW-list: the WebSocket handshake headers and
//     Authorization (the agent's bearer secret). Every identity header (x-dub-*, x-user*,
//     cookie, ...) is dropped, so nothing the caller sends can pose as a signed-in user.
//   - no session check: the agent has no Dub account. The bearer secret is compared by
//     event-service (agentUpgradeAllowed, constant-time) exactly as before; with the
//     feature flag OFF event-service refuses the upgrade (404) regardless.
//   - no timeout: the socket is long-lived by design.
import type { Context } from "hono";
import type { GatewayEnv } from "../env";
import type { GatewayVariables } from "../context";
import { gatewayError, GATEWAY_ROUTE_NOT_FOUND } from "../context";

export const AGENT_DIGEST_WS_PATH = "/agent/event-digest/ws";

const FORWARD_HEADERS = new Set([
  "upgrade",
  "connection",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-protocol",
  "sec-websocket-extensions",
  "authorization",
]);

/** Allow-list copy: handshake headers + the bearer secret only. */
export function agentForwardHeaders(incoming: Headers): Headers {
  const out = new Headers();
  incoming.forEach((value, key) => {
    if (FORWARD_HEADERS.has(key.toLowerCase())) out.set(key, value);
  });
  return out;
}

export async function agentDigestWsHandler(
  c: Context<{ Bindings: GatewayEnv; Variables: GatewayVariables }>,
): Promise<Response> {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
    throw gatewayError(GATEWAY_ROUTE_NOT_FOUND, `No route for ${AGENT_DIGEST_WS_PATH}`, 404);
  }
  const req = new Request(`https://svc${AGENT_DIGEST_WS_PATH}`, {
    method: "GET",
    headers: agentForwardHeaders(c.req.raw.headers),
  });
  const fetcher = c.env.SVC_EVENT as unknown as { fetch: (r: Request) => Promise<Response> };
  return fetcher.fetch(req);
}
