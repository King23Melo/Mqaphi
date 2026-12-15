import test from "node:test";
import assert from "node:assert/strict";
import { AssignmentSlots, MutationLock, runSequentially, runCheckpointedSequentially, ApprovalRegistry, PendingInvalidations, parseConcurrencyLimit } from "./concurrency.js";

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

test("pending dependency invalidations hold assignments until the whole decision is persisted", () => {
  const guard = new PendingInvalidations();
  guard.hold(["A", "B"]);
  assert.equal(guard.has("A"), true);
  assert.equal(guard.has("B"), true);
  assert.equal(guard.has("C"), false);
  guard.release(["A"]);
  assert.equal(guard.has("A"), false);
  assert.equal(guard.has("B"), true);
  guard.release(["B"]);
  assert.equal(guard.size, 0);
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


test("checkpointed assignment resumes from the last persisted step without replaying completed work", async () => {
  const steps = ["create-file-a", "update-file-b", "validate"];
  const executed: string[] = [];
  const persisted: string[] = [];
  let failedStep = "";

  const firstRun = await runCheckpointedSequentially(
    steps,
    0,
    async step => {
      executed.push(step);
      if (step === "update-file-b") throw new Error("simulated write failure");
      return { step, ok: true };
    },
    async step => { persisted.push(step); },
    async step => { failedStep = step; }
  );

  assert.equal(firstRun.failedIndex, 1);
  assert.deepEqual(executed, ["create-file-a", "update-file-b"]);
  assert.deepEqual(persisted, ["create-file-a"]);
  assert.equal(failedStep, "update-file-b");

  const resumed = await runCheckpointedSequentially(
    steps,
    persisted.length,
    async step => {
      executed.push(step);
      return { step, ok: true };
    },
    async step => { persisted.push(step); },
    async step => { failedStep = step; }
  );

  assert.equal(resumed.failedIndex, -1);
  assert.deepEqual(executed, ["create-file-a", "update-file-b", "update-file-b", "validate"]);
  assert.deepEqual(persisted, ["create-file-a", "update-file-b", "validate"]);
});

test("checkpoint persistence failure stops the assignment at the uncheckpointed step", async () => {
  const executed: string[] = [];
  const persisted: string[] = [];
  let failed = "";
  const result = await runCheckpointedSequentially(
    ["step-a", "step-b", "step-c"],
    0,
    async step => { executed.push(step); return step; },
    async step => {
      if (step === "step-b") throw new Error("checkpoint store unavailable");
      persisted.push(step);
    },
    async (step, _index, error) => { failed = `${step}:${error instanceof Error ? error.message : "unknown"}`; }
  );
  assert.equal(result.failedIndex, 1);
  assert.deepEqual(executed, ["step-a", "step-b"]);
  assert.deepEqual(persisted, ["step-a"]);
  assert.equal(failed, "step-b:checkpoint store unavailable");
});


test("orderly shutdown denies every pending approval and clears the registry", async () => {
  const approvals = new ApprovalRegistry();
  const first = approvals.request("shutdown-A", 5_000);
  const second = approvals.request("shutdown-B", 5_000);
  approvals.rejectAll();
  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.equal(approvals.size, 0);
  assert.equal(approvals.resolve("shutdown-A", true), false);
});


test("concurrency parser defaults missing values to one and accepts only integer limits 1-3", () => {
  assert.equal(parseConcurrencyLimit(undefined, "BRIDGE_MAX_CONCURRENT_TASKS"), 1);
  assert.equal(parseConcurrencyLimit("", "BRIDGE_MAX_CONCURRENT_TASKS"), 1);
  assert.equal(parseConcurrencyLimit("   ", "BRIDGE_MAX_CONCURRENT_TASKS"), 1);
  for (const value of ["1", "2", "3", " 2 "]) {
    const parsed = parseConcurrencyLimit(value, "BRIDGE_MAX_CONCURRENT_TASKS");
    assert.ok(Number.isInteger(parsed) && parsed >= 1 && parsed <= 3);
  }
});

test("concurrency parser rejects malformed, non-finite, fractional and out-of-range values", () => {
  for (const value of ["2.5", "0", "-1", "4", "abc", "Infinity", "NaN", "1e2", "2x"]) {
    assert.throws(() => parseConcurrencyLimit(value, "BRIDGE_MAX_CONCURRENT_ASSIGNMENTS"), /integer from 1 to 3/);
  }
});
