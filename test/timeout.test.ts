import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { TimeoutError, TimeoutGuard, withTimeout } from "../src/timeout.ts";

mock.timers.enable({ apis: ["setTimeout"] });

test("rejects with TimeoutError when the work never answers", async () => {
  const p = withTimeout(new Promise<never>(() => {}), 15000);
  mock.timers.tick(15000);
  await assert.rejects(p, TimeoutError);
});

test("passes through an answer or an error that comes in time", async () => {
  assert.equal(await withTimeout(Promise.resolve(42), 15000), 42);
  await assert.rejects(withTimeout(Promise.reject(new Error("boom")), 15000), /boom/);
});

test("a late answer after the timeout is ignored", async () => {
  let resolve!: (v: number) => void;
  const p = withTimeout(new Promise<number>((r) => (resolve = r)), 1000);
  mock.timers.tick(1000);
  resolve(1);
  await assert.rejects(p, TimeoutError);
});

const flushMicrotasks = () => new Promise<void>((r) => setImmediate(r));

test("TimeoutGuard: no second request while a timed-out one is still running", async () => {
  const guard = new TimeoutGuard();
  const releases: (() => void)[] = [];
  let sent = 0;
  const start = () => {
    sent++;
    return new Promise<string>((r) => releases.push(() => r("ok")));
  };
  const first = guard.run(start, 1000);
  mock.timers.tick(1000);
  await assert.rejects(first, TimeoutError);

  const second = guard.run(start, 1000);
  await flushMicrotasks();
  assert.equal(sent, 1, "waits for the stuck request instead of sending a copy");
  mock.timers.tick(1000);
  await assert.rejects(second, TimeoutError, "and gives up if it is still stuck");
  assert.equal(sent, 1);

  releases[0]();
  await flushMicrotasks();
  const third = guard.run(start, 1000);
  await flushMicrotasks();
  assert.equal(sent, 2, "sends again once the stuck request has finished");
  releases[1]();
  assert.equal(await third, "ok");
});
