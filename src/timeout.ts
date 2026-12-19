/** Thrown by withTimeout when the work takes too long. */
export class TimeoutError extends Error {}

/**
 * Settles like `work`, or rejects with TimeoutError after `ms`. The work itself is not cancelled
 * (Obsidian's requestUrl takes no AbortSignal); its late answer is ignored.
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(`No answer after ${ms / 1000} s`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Runs requests with a timeout, keeping at most one timed-out request outstanding. A timed-out
 * request cannot be cancelled, so while it still runs:
 * - the same request (same key) joins it instead of sending a copy, so a request that is slow
 *   rather than stuck still succeeds on a later try;
 * - any other request fails at once, instead of piling more heavy work onto a busy server.
 */
export class TimeoutGuard {
  private stuck: { key: string; work: Promise<unknown> } | null = null;

  async run<T>(key: string, start: () => Promise<T>, ms: number): Promise<T> {
    if (this.stuck) {
      if (this.stuck.key !== key) throw new TimeoutError("Still waiting on an earlier request");
      return withTimeout(this.stuck.work as Promise<T>, ms);
    }
    const work = start();
    try {
      return await withTimeout(work, ms);
    } catch (e) {
      if (e instanceof TimeoutError) this.track(key, work);
      throw e;
    }
  }

  private track(key: string, work: Promise<unknown>): void {
    const stuck = { key, work };
    this.stuck = stuck;
    const done = () => {
      if (this.stuck === stuck) this.stuck = null;
    };
    work.then(done, done);
  }
}
