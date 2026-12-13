import test from "node:test";
import assert from "node:assert/strict";
import { AssignmentSlots, MutationLock, runSequentially, ApprovalRegistry } from "./concurrency.js";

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

test("a failed running assignment does not cancel another running assignment", async () => {
  const slots = new AssignmentSlots(3);
  const releaseA = slots.acquire()!;
  const releaseB = slots.acquire()!;
  const gateB = deferred<string>();
  let bStarted = false;
  const assignmentA = (async () => {
    try { throw new Error("assignment A failed"); }
    finally { releaseA(); }
  })();
  const assignmentB = (async () => {
    bStarted = true;
    try { return await gateB.promise; }
    finally { releaseB(); }
  })();
  await assert.rejects(assignmentA, /assignment A failed/);
  assert.equal(bStarted, true, "B must continue while A fails");
  assert.equal(slots.size, 1, "B retains its active slot after A releases");
  gateB.resolve("assignment B completed");
  assert.equal(await assignmentB, "assignment B completed");
  assert.equal(slots.size, 0);
});

test("approval responses resolve only the matching concurrent request", async () => {
  const approvals = new ApprovalRegistry();
  const first = approvals.request("approval-A", 5_000);
  const second = approvals.request("approval-B", 5_000);
  assert.equal(approvals.size, 2);
  assert.equal(approvals.resolve("approval-B", false), true);
  assert.equal(await second, false, "B receives B's rejection");
  assert.equal(approvals.size, 1);
  assert.equal(approvals.resolve("approval-A", true), true);
  assert.equal(await first, true, "A receives A's approval");
  assert.equal(approvals.size, 0);
  assert.equal(approvals.resolve("approval-A", false), false, "completed IDs cannot resolve twice");
});

test("approval timeout denies and removes only its own pending request", async () => {
  const approvals = new ApprovalRegistry();
  const timedOut = approvals.request("timeout-A", 5);
  const stillPending = approvals.request("pending-B", 5_000);
  assert.equal(await timedOut, false);
  assert.equal(approvals.size, 1);
  assert.equal(approvals.resolve("pending-B", true), true);
  assert.equal(await stillPending, true);
});


test("assignment steps execute sequentially and preserve declared order", async () => {
  const order: string[] = [];
  const stoppedAt = await runSequentially(["inspect", "validate", "report"], async step => {
    order.push(`start:${step}`);
    await new Promise(resolve => setImmediate(resolve));
    order.push(`end:${step}`);
    return true;
  });
  assert.equal(stoppedAt, -1);
  assert.deepEqual(order, [
    "start:inspect", "end:inspect",
    "start:validate", "end:validate",
    "start:report", "end:report"
  ]);
});

test("assignment stops after the first failed step and never starts later steps", async () => {
  const order: string[] = [];
  const stoppedAt = await runSequentially(["first", "fails", "must-not-run"], async step => {
    order.push(step);
    return step !== "fails";
  });
  assert.equal(stoppedAt, 1);
  assert.deepEqual(order, ["first", "fails"]);
});
