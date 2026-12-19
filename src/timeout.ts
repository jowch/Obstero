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
 * request cannot be cancelled, so while one is still running, the next waits for it (up to its own
 * timeout) instead of piling a second copy of the same heavy work onto a busy server.
 */
export class TimeoutGuard {
  private stuck: Promise<void> | null = null;

  async run<T>(start: () => Promise<T>, ms: number): Promise<T> {
    if (this.stuck) await withTimeout(this.stuck, ms);
    const work = start();
    try {
      return await withTimeout(work, ms);
    } catch (e) {
      if (e instanceof TimeoutError) this.track(work);
      throw e;
    }
  }

  private track(work: Promise<unknown>): void {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    this.stuck = settled;
    void settled.then(() => {
      if (this.stuck === settled) this.stuck = null;
    });
  }
}
