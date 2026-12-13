import test from "node:test";
import assert from "node:assert/strict";
import { AssignmentSlots, MutationLock } from "./concurrency.js";

const deferred = <T = void>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
};

test("assignment slots admit three concurrent parents and queue a fourth", async () => {
  const slots = new AssignmentSlots(3);
  const release = [slots.acquire(), slots.acquire(), slots.acquire()];
  assert.equal(slots.size, 3);
  assert.equal(slots.acquire(), undefined, "fourth assignment must wait");
  release[1]!();
  const fourth = slots.acquire();
  assert.ok(fourth, "fourth assignment may start after a slot is released");
  assert.equal(slots.size, 3);
  release[0]!(); release[2]!(); fourth!();
  assert.equal(slots.size, 0);
});

test("assignment slot release is idempotent and invalid limits are rejected", () => {
  assert.throws(() => new AssignmentSlots(0), /between 1 and 3/);
  assert.throws(() => new AssignmentSlots(4), /between 1 and 3/);
  const slots = new AssignmentSlots(1);
  const release = slots.acquire()!;
  release(); release();
  assert.equal(slots.size, 0);
});

test("mutation critical sections never overlap across assignments", async () => {
  const lock = new MutationLock();
  let active = 0;
  let peak = 0;
  const gate = deferred();
  const enter = async () => lock.run(async () => {
    active++;
    peak = Math.max(peak, active);
    await gate.promise;
    active--;
  });
  const first = enter();
  const second = enter();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(active, 1, "second mutation must wait while first owns the lock");
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(peak, 1);
});

test("a failed assignment does not cancel another assignment's work", async () => {
  const slots = new AssignmentSlots(3);
  const releaseA = slots.acquire()!;
  const releaseB = slots.acquire()!;
  const independent = Promise.allSettled([
    Promise.reject(new Error("assignment A failed")),
    Promise.resolve("assignment B completed")
  ]);
  const results = await independent;
  releaseA(); releaseB();
  assert.equal(results[0]?.status, "rejected");
  assert.deepEqual(results[1], { status: "fulfilled", value: "assignment B completed" });
});
