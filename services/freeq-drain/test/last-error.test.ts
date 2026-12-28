// T-1688: last_error carries the HTTP status and the response's `error.code` — and NOTHING else
// from the body (no message, no details). The 104 failed evt.notification rows of Nov-Dec 2026
// said only "returned 502", so the real cause (a 401 one hop down) could not be read from D1.
import { describe, it, expect } from "vitest";
import { drain } from "@dub/freeq";
import type { Env } from "../src/env";
import { makeDeliver, errorCodeOf } from "../src/routing";
import { makeD1, seed, readRow } from "./d1";

const OPTS = { batchSize: 25, maxAttempts: Number.MAX_SAFE_INTEGER } as const;

function svcReturning(status: number, body: BodyInit | null) {
  return {
    async fetch() {
      return new Response(body, { status });
    },
  } as unknown as import("@cloudflare/workers-types").Fetcher;
}

async function lastErrorFor({ status, body }: { status: number; body: BodyInit | null }) {
  const { d1, raw } = makeD1();
  const env = { SVC_NOTIFICATION: svcReturning(status, body) } as unknown as Env;
  seed(raw, "r1", "evt.notification", { id: "evt_1", name: "task.created", payload: {} });
  await drain(d1, makeDeliver(env), OPTS);
  return readRow(raw, "r1")!.last_error;
}

describe("last_error on a failed delivery", () => {
  it("keeps status + error.code, and drops message and details", async () => {
    const body = JSON.stringify({
      error: {
        code: "NOTIF_RECIPIENT_RESOLUTION_FAILED",
        message: "could not resolve recipients for user_secret@example.com",
        retryable: true,
        details: { eventId: "evt_1", email: "a@example.com" },
      },
    });
    const err = await lastErrorFor({ status: 502, body });
    expect(err).toBe(
      "freeq-drain: evt.notification -> SVC_NOTIFICATION/internal/events-async returned 502 (NOTIF_RECIPIENT_RESOLUTION_FAILED)",
    );
    expect(err).not.toContain("example.com");
    expect(err).not.toContain("could not resolve");
    expect(err).not.toContain("evt_1\"");
  });

  it("falls back to status only when the body is not the standard error JSON", async () => {
    expect(await lastErrorFor({ status: 502, body: "<html>bad gateway user@example.com</html>" })).toBe(
      "freeq-drain: evt.notification -> SVC_NOTIFICATION/internal/events-async returned 502",
    );
    expect(await lastErrorFor({ status: 500, body: null })).toBe(
      "freeq-drain: evt.notification -> SVC_NOTIFICATION/internal/events-async returned 500",
    );
  });

  it("drops a code that is not a short code-shaped string (free text never reaches last_error)", async () => {
    const body = JSON.stringify({ error: { code: "hello alice@example.com, your password is x" } });
    expect(await lastErrorFor({ status: 500, body })).toBe(
      "freeq-drain: evt.notification -> SVC_NOTIFICATION/internal/events-async returned 500",
    );
  });
});

describe("errorCodeOf", () => {
  it("reads error.code only", async () => {
    expect(await errorCodeOf(new Response(JSON.stringify({ error: { code: "AUTH_INVALID_TOKEN" } })))).toBe(
      "AUTH_INVALID_TOKEN",
    );
  });
  it("is null for non-JSON, non-object and missing-code bodies", async () => {
    expect(await errorCodeOf(new Response("nope"))).toBeNull();
    expect(await errorCodeOf(new Response("null"))).toBeNull();
    expect(await errorCodeOf(new Response(JSON.stringify({ error: {} })))).toBeNull();
    expect(await errorCodeOf(new Response(JSON.stringify({ error: { code: 502 } })))).toBeNull();
  });
});
