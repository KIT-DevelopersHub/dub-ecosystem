// The waiting line in front of the Mac mini (T-1021). Owner decision (M-9): everyone may
// use the AI, and when several ask at once they wait their turn. The Mac mini runs one
// local model with limited memory, so the hub hands it ONE request at a time — header
// panel questions, event questions and the scheduled summaries all share this line.
//
// Pure (no Durable Object types) so it is unit-tested directly.

export class LineFullError extends Error {
  constructor() {
    super("ai line full");
    this.name = "LineFullError";
  }
}

export interface SerialLine {
  /** Run `job` after every earlier job has settled. Rejects with LineFullError when `max` are already waiting. */
  run<T>(job: () => Promise<T>): Promise<T>;
  /** Jobs queued or running right now. */
  size(): number;
}

export function createSerialLine(max: number): SerialLine {
  let tail: Promise<unknown> = Promise.resolve();
  let count = 0;
  return {
    run<T>(job: () => Promise<T>): Promise<T> {
      if (count >= max) return Promise.reject(new LineFullError());
      count += 1;
      const turn = tail.then(job);
      // The next job waits for this one to settle, whether it resolved or failed.
      tail = turn.then(
        () => undefined,
        () => undefined,
      );
      return turn.finally(() => {
        count -= 1;
      });
    },
    size: () => count,
  };
}
