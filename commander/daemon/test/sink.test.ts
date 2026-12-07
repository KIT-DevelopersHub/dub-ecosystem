import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpRunSink } from "../src/sink.ts";
import type { Run, RunEvent } from "../src/types.ts";

const run = { id: "r1", prompt: "p", cwd: "/", status: "running" } as unknown as Run;
const ev = (n: number) => ({ type: "log", at: "t", n }) as unknown as RunEvent;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

describe("HttpRunSink ordering and resilience", () => {
  it("delivers one run's requests in order", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      await new Promise((r) => setTimeout(r, seen.length === 0 ? 30 : 1));
      seen.push(`${url}|${init.body.length > 0}`);
      return new Response("ok");
    });
    const sink = new HttpRunSink("http://svc");
    sink.runStarted(run);
    sink.runEvent("r1", ev(1));
    sink.runEvent("r1", ev(2));
    await sink.flush(2000);
    expect(seen.map((s) => s.split("|")[0])).toEqual([
      "http://svc/runs",
      "http://svc/runs/r1/events",
      "http://svc/runs/r1/events",
    ]);
  });

  it("keeps delivering after a synchronous failure, with no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: { body: string }) => {
      bodies.push(init.body);
      return new Response("ok");
    });
    const sink = new HttpRunSink("http://svc");
    const circular: Record<string, unknown> = {};
    circular.self = circular; // JSON.stringify throws synchronously
    sink.runEvent("r1", { type: "log", at: "t", circular } as unknown as RunEvent);
    sink.runEvent("r1", ev(2));
    sink.runEvent("r1", ev(3));
    await sink.flush(2000);
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", onUnhandled);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain('"n":2');
    expect(bodies[1]).toContain('"n":3');
    expect(unhandled).toEqual([]);
  });

  it("moves on after the time limit when one request never returns", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const bodies: string[] = [];
    let first = true;
    vi.stubGlobal("fetch", (_u: string, init: { body: string; signal?: AbortSignal }) => {
      if (first) {
        first = false;
        // Never resolves on its own; only an abort ends it.
        return new Promise((_res, rej) => {
          init.signal?.addEventListener("abort", () => rej(init.signal!.reason));
        });
      }
      bodies.push(init.body);
      return Promise.resolve(new Response("ok"));
    });
    const sink = new HttpRunSink("http://svc", undefined, 50);
    sink.runEvent("r1", ev(1));
    sink.runEvent("r1", ev(2));
    await until(() => bodies.length === 1);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('"n":2');
  });
});
