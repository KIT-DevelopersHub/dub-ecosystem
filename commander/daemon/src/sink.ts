// Optional run persistence sink. The daemon is a local (loopback) Node process and
// cannot reach the shared dub-core D1 directly (ADR 0004), so it persists runs by
// POSTing them to commander-service, which owns the D1 binding. Best-effort: a failed
// persist is logged and swallowed — it never fails or blocks the actual run.
import type { Run, RunEvent } from "./types.ts";

export interface RunSink {
  /** Persist a newly created run row (commander_runs). */
  runStarted(run: Run): void;
  /** Persist one run event (commander_run_events) + fold status/exit into the run row. */
  runEvent(runId: string, event: RunEvent): void;
  /** Wait (at most timeoutMs) for in-flight persistence requests — used before exit. */
  flush?(timeoutMs: number): Promise<void>;
}

/** No-op sink used when no commander-service URL is configured. */
export const nullSink: RunSink = {
  runStarted() {},
  runEvent() {},
};

export class HttpRunSink implements RunSink {
  // NB: explicit fields (not TS "parameter properties"), so the daemon runs under
  // `node --experimental-strip-types` — strip-only mode rejects parameter properties.
  private baseUrl: string;
  private token?: string;
  private inflight = new Set<Promise<unknown>>();

  private requestTimeoutMs: number;

  constructor(baseUrl: string, token?: string, requestTimeoutMs = 10_000) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "content-type": "application/json" };
    if (this.token) h["x-commander-token"] = this.token;
    return h;
  }

  // Requests of one run are sent strictly one after another. Fired concurrently they can
  // reach commander-service out of order: an event arriving before its run row exists is
  // dropped, and a late "running" status can overwrite the final "succeeded".
  private tails = new Map<string, Promise<unknown>>();

  private post(runId: string, path: string, body: unknown): void {
    // Fire-and-forget; swallow every failure (persistence is best-effort).
    // The whole body is guarded: a synchronous throw (bad URL, unserialisable body) must
    // not leave a rejected promise that drops the rest of the run's queue. Each request
    // has a time limit (AbortSignal.timeout's timer does not keep the process alive).
    const send = async (): Promise<void> => {
      try {
        await fetch(`${this.baseUrl}${path}`, {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
      } catch (err: unknown) {
        console.warn(`[commander-daemon] persist ${path} failed:`, (err as Error)?.message ?? err);
      }
    };
    const p = (this.tails.get(runId) ?? Promise.resolve()).then(send);
    this.tails.set(runId, p);
    // Tracked only so a shutdown can wait for them (flush); never awaited otherwise.
    this.inflight.add(p);
    void p.finally(() => {
      this.inflight.delete(p);
      if (this.tails.get(runId) === p) this.tails.delete(runId);
    });
  }

  async flush(timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.inflight]),
      new Promise<void>((r) => (timer = setTimeout(r, timeoutMs))),
    ]);
    clearTimeout(timer);
  }

  runStarted(run: Run): void {
    this.post(run.id, "/runs", {
      id: run.id,
      prompt: run.prompt,
      cwd: run.cwd,
      taskId: run.taskId ?? null,
      sessionId: run.sessionId ?? null,
      status: run.status,
    });
  }

  runEvent(runId: string, event: RunEvent): void {
    // type/at are columns; everything else on the event becomes the JSON payload.
    const { type, at, ...rest } = event as RunEvent & { at: string };
    this.post(runId, `/runs/${runId}/events`, { type, at, payload: rest });
  }
}
