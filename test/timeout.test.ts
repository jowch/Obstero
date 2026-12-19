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

test("TimeoutGuard: a retry joins the timed-out request; other requests fail fast meanwhile", async () => {
  const guard = new TimeoutGuard();
  const releases: (() => void)[] = [];
  let sent = 0;
  const start = () => {
    sent++;
    return new Promise<string>((r) => releases.push(() => r(`answer ${sent}`)));
  };
  const first = guard.run("A", start, 1000);
  mock.timers.tick(1000);
  await assert.rejects(first, TimeoutError);

  await assert.rejects(guard.run("B", start, 1000), TimeoutError, "a different request fails at once");
  const joined = guard.run("A", start, 1000);
  await flushMicrotasks();
  assert.equal(sent, 1, "the same request joins instead of sending a copy");
  releases[0]();
  assert.equal(await joined, "answer 1", "and gets the late answer of the slow request");

  await flushMicrotasks();
  const next = guard.run("B", start, 1000);
  assert.equal(sent, 2, "sends normally once nothing is stuck");
  releases[1]();
  assert.equal(await next, "answer 2");
});

test("TimeoutGuard: a join can time out too, and the request stays tracked", async () => {
  const guard = new TimeoutGuard();
  let sent = 0;
  const start = () => {
    sent++;
    return new Promise<string>(() => {});
  };
  const first = guard.run("A", start, 1000);
  mock.timers.tick(1000);
  await assert.rejects(first, TimeoutError);
  const joined = guard.run("A", start, 1000);
  mock.timers.tick(1000);
  await assert.rejects(joined, TimeoutError);
  await assert.rejects(guard.run("B", start, 1000), TimeoutError, "still stuck, so others fail fast");
  assert.equal(sent, 1);
});
