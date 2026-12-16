import test from "node:test";
import assert from "node:assert/strict";
import { migrateLegacyDurableAssignment, startAssignmentStep, pauseAssignmentAtCheckpoint, failAssignmentStep, isAllowedAssignmentTransition, applyLeadEngineerCommand, assignmentPlanFingerprint, bindAssignmentPlan, countOccupiedSlots, invalidateDurableDependents, makeDurableAssignment, markAssignmentIntegrityFailure, markAssignmentSucceeded, invalidateAssignmentForReview, failAssignment, checkpointAssignmentStep, parseLeadEngineerCommand, recoverInterruptedAssignment, transitionAssignment, validateDurableAssignment, validateAssignmentCollection, assertAssignmentCanInitialize, hasAssignmentProgressMarker, assertAssignmentEnvelopeIdentity } from "./assignment-lifecycle.js";

const record = (id: string, deps: string[] = [], declaredStepIds: string[] = []) => makeDurableAssignment({ assignmentId: id, issueNumber: id.charCodeAt(0), taskId: "task-" + id, dependsOn: deps, planSha256: "a".repeat(64), declaredStepIds: declaredStepIds.length ? declaredStepIds : ["placeholder"] });

const persistedState = (base: ReturnType<typeof record>, state: ReturnType<typeof record>["state"], patch: Record<string, unknown> = {}) =>
  validateDurableAssignment({ ...base, ...patch, state, revision: base.revision + 1, updatedAt: new Date().toISOString() });

const completedRecord = (id: string, deps: string[] = []) => {
  const running = transitionAssignment(record(id, deps, ["completed"]), { state: "running", slotHeld: true });
  const checkpointed = checkpointAssignmentStep(startAssignmentStep(running, "completed"), "completed", 1);
  return markAssignmentSucceeded(checkpointed);
};


test("missing durable state cannot reinitialize an assignment with lifecycle evidence", () => {
  assert.doesNotThrow(() => assertAssignmentCanInitialize(false, false, ["bridge-task"]));
  assert.doesNotThrow(() => assertAssignmentCanInitialize(true, true, ["bridge-running"]));
  assert.throws(() => assertAssignmentCanInitialize(false, true, []), /Durable assignment state is missing/);
  for (const label of ["bridge-blocked", "bridge-running", "bridge-failed", "bridge-review", "bridge-complete", "bridge-invalidated"]) {
    assert.throws(() => assertAssignmentCanInitialize(false, false, [label]), /refusing to reinitialize/);
  }
});

test("durable records validate and reconstruct revisioned state", () => {
  const a1 = transitionAssignment(record("A", [], ["one", "two"]), { state: "running", startedAt: new Date().toISOString() });
  const a2 = checkpointAssignmentStep(startAssignmentStep(a1, "one"), "one", 1);
  const a = checkpointAssignmentStep(startAssignmentStep(a2, "two"), "two", 2);
  assert.equal(validateDurableAssignment(JSON.parse(JSON.stringify(a))).nextStepIndex, 2);
  assert.throws(() => validateDurableAssignment({ ...a, revision: 0 }));
  assert.throws(() => validateDurableAssignment({ ...a, planSha256: "not-a-sha256" }));
  assert.throws(() => validateDurableAssignment({ ...a, dependsOn: ["valid", 42] }));
  assert.throws(() => validateDurableAssignment({ ...a, completedStepIds: ["same", "same"] }));
  assert.throws(() => validateDurableAssignment({ ...a, slotHeld: "yes" }));
  assert.throws(() => validateDurableAssignment({ ...a, updatedAt: 123 }));
  assert.throws(() => validateAssignmentCollection([a, a]), /Duplicate durable assignment/);
});

test("Lead Engineer commands parse strictly and reject incomplete reject/resolve", () => {
  assert.deepEqual(parseLeadEngineerCommand("/mqaphi accept A"), { action: "accept", assignmentId: "A" });
  assert.deepEqual(parseLeadEngineerCommand("/bridge accept A"), { action: "accept", assignmentId: "A" }, "legacy /bridge alias remains supported");
  assert.deepEqual(parseLeadEngineerCommand("/bridge reject A -- evidence failed"), { action: "reject", assignmentId: "A", reason: "evidence failed" });
  assert.deepEqual(parseLeadEngineerCommand("/mqaphi resolve A resume"), { action: "resolve", assignmentId: "A", resolution: "resume" });
  assert.deepEqual(parseLeadEngineerCommand("/bridge resolve A resume"), { action: "resolve", assignmentId: "A", resolution: "resume" });
  assert.throws(() => parseLeadEngineerCommand("/bridge reject A"), /requires a reason/);
  assert.throws(() => parseLeadEngineerCommand("/bridge resolve A"), /requires either/);
  assert.equal(parseLeadEngineerCommand("ordinary comment"), undefined);
});

test("reject requires a non-empty reason and accepts the documented command envelope", () => {
  assert.throws(() => parseLeadEngineerCommand("/bridge reject root-assignment"), /requires a reason/);
  assert.throws(() => parseLeadEngineerCommand("/bridge reject root-assignment --   "), /requires a reason/);
  assert.deepEqual(
    parseLeadEngineerCommand("/bridge reject root-assignment -- Rejected during qualification testing"),
    { action: "reject", assignmentId: "root-assignment", reason: "Rejected during qualification testing" }
  );
});

test("accept is restricted to agent success and records authorized decision", () => {
  const planned = checkpointAssignmentStep(startAssignmentStep(transitionAssignment(record("A", [], ["done"]), { state: "running", slotHeld: true }), "done"), "done", 1);
  const done = persistedState(planned, "agent-succeeded-awaiting-review", { slotHeld: false });
  assert.equal(applyLeadEngineerCommand(done, { action: "accept", assignmentId: "A" }, "King23Melo").state, "lead-engineer-accepted");
  assert.throws(() => applyLeadEngineerCommand(record("A"), { action: "accept", assignmentId: "A" }, "King23Melo"), /Only agent-succeeded/);
});

test("failed assignments retain a slot until explicit Lead Engineer resolution", () => {
  const failed = transitionAssignment(record("A"), { state: "failed-awaiting-resolution" });
  assert.equal(countOccupiedSlots([failed]), 1);
  const resumed = applyLeadEngineerCommand(failed, { action: "resolve", assignmentId: "A", resolution: "resume" }, "King23Melo");
  assert.equal(resumed.state, "reopened-ready-to-resume");
  assert.equal(countOccupiedSlots([resumed]), 0);
  const cancelled = applyLeadEngineerCommand(failed, { action: "resolve", assignmentId: "A", resolution: "cancel" }, "King23Melo");
  assert.equal(cancelled.state, "cancelled");
});

test("rejection invalidates all transitive dependents", () => {
  const a = completedRecord("A");
  const b = transitionAssignment(record("B", ["A"]), { state: "queued" });
  const c = transitionAssignment(record("C", ["B"]), { state: "running", slotHeld: true });
  const d = record("D");
  const result = invalidateDurableDependents([a,b,c,d], "A");
  assert.deepEqual(result.map(x => x.state), ["invalidated-dependency-review","invalidated-dependency-review","invalidated-dependency-review","queued"]);
  assert.equal(countOccupiedSlots(result), 1);
});

test("rejection propagation can resume idempotently after a partial durable write", () => {
  const reason = "Dependency evidence was rejected.";
  const command = { action: "reject" as const, assignmentId: "A", reason };
  const completed = completedRecord("A");
  const rejected = applyLeadEngineerCommand(completed, command, "King23Melo");
  const firstRevision = rejected.revision;

  // Simulate a crash after the root rejection was persisted but before its child.
  const resumed = invalidateDurableDependents([rejected, record("B", ["A"])], "A", "King23Melo", reason);
  assert.equal(resumed[0]!.revision, firstRevision, "already persisted root rejection is not rewritten");
  assert.equal(resumed[0]!.leadEngineer?.decision, "rejected");
  assert.equal(resumed[1]!.state, "invalidated-dependency-review");

  const replayed = applyLeadEngineerCommand(resumed[0]!, command, "King23Melo");
  assert.equal(replayed.revision, firstRevision);
  assert.throws(() => applyLeadEngineerCommand(resumed[0]!, { ...command, reason: "Different decision" }, "King23Melo"), /Only completed assignments/);
});

test("dependency rejection preserves already-cancelled downstream assignments", () => {
  const root = completedRecord("A");
  const cancelled = persistedState(record("B", ["A"]), "cancelled", { slotHeld: false, leadEngineer: { decision: "cancelled", actor: "King23Melo", at: new Date().toISOString() } });
  const child = transitionAssignment(record("C", ["B"]), { state: "queued" });
  const result = invalidateDurableDependents([root, cancelled, child], "A", "King23Melo", "Root rejected.");
  assert.equal(result[0]!.state, "invalidated-dependency-review");
  assert.equal(result[1]!.state, "cancelled");
  assert.equal(result[2]!.state, "invalidated-dependency-review");
  assert.equal(countOccupiedSlots(result), 0);
});

test("resume only changes lifecycle state; checkpoints remain intact", () => {
  const started = transitionAssignment(record("A", [], ["s1", "s2", "s3"]), { state: "running", slotHeld: true });
  const one = checkpointAssignmentStep(startAssignmentStep(started, "s1"), "s1", 1);
  const two = checkpointAssignmentStep(startAssignmentStep(one, "s2"), "s2", 2);
  const failed = failAssignmentStep(startAssignmentStep(two, "s3"), "s3", "step failed");
  const resumed = applyLeadEngineerCommand(failed, { action: "resolve", assignmentId: "A", resolution: "resume" }, "King23Melo");
  assert.equal(resumed.nextStepIndex, 2);
  assert.deepEqual(resumed.completedStepIds, ["s1","s2"]);
});

test("queued invalidated dependents do not consume execution slots", () => {
  const a = completedRecord("A");
  const b = record("B", ["A"]);
  const result = invalidateDurableDependents([a, b], "A");
  assert.equal(result[0]!.state, "invalidated-dependency-review");
  assert.equal(result[1]!.state, "invalidated-dependency-review");
  assert.equal(countOccupiedSlots(result), 0);
});

test("process restart converts running work to held failure without losing checkpoints", () => {
  const started = transitionAssignment(record("R", [], ["inspect", "prepare", "write-config"]), {
    state: "running", slotHeld: true, startedAt: new Date().toISOString()
  });
  const inspected = checkpointAssignmentStep(startAssignmentStep(started, "inspect"), "inspect", 1);
  const running = checkpointAssignmentStep(startAssignmentStep(inspected, "prepare"), "prepare", 2);
  const inFlight = startAssignmentStep(running, "write-config");
  const recovered = recoverInterruptedAssignment(JSON.parse(JSON.stringify(inFlight)));
  assert.equal(recovered.state, "failed-awaiting-resolution");
  assert.equal(recovered.failedStepId, "write-config");
  assert.equal(recovered.activeStepId, undefined);
  assert.match(recovered.error ?? "", /write-config.*side effects may be partial/);
  assert.equal(recovered.slotHeld, true);
  assert.equal(recovered.nextStepIndex, 2);
  assert.deepEqual(recovered.completedStepIds, ["inspect", "prepare"]);
  assert.equal(countOccupiedSlots([recovered]), 1);

  // A repeated startup/poll pass must not create another transition.
  const recoveredAgain = recoverInterruptedAssignment(recovered);
  assert.equal(recoveredAgain.revision, recovered.revision);
  assert.equal(recoveredAgain.nextStepIndex, 2);
  assert.deepEqual(recoveredAgain.completedStepIds, ["inspect", "prepare"]);
});

test("active step is recorded before execution and cleared when checkpoint succeeds", () => {
  const running = transitionAssignment(record("I", [], ["create-file"]), { state: "running", slotHeld: true });
  const inFlight = startAssignmentStep(running, "create-file");
  assert.equal(inFlight.activeStepId, "create-file");
  const checkpointed = checkpointAssignmentStep(inFlight, "create-file", 1);
  assert.equal(checkpointed.activeStepId, undefined);
  assert.equal(checkpointed.failedStepId, undefined);
  assert.equal(checkpointed.nextStepIndex, 1);
  assert.deepEqual(checkpointed.completedStepIds, ["create-file"]);
});

test("process restart leaves completed and queued assignments unchanged", () => {
  const queued = record("Q");
  const completed = completedRecord("D");
  assert.equal(recoverInterruptedAssignment(queued), queued);
  assert.equal(recoverInterruptedAssignment(completed), completed);
});



test("durable collection tolerates missing prerequisites without making them executable", () => {
  const orphan = record("ORPHAN", ["identity-that-no-longer-exists"]);
  assert.doesNotThrow(() => validateAssignmentCollection([orphan]));
});

test("durable assignment plan fingerprint rejects edits and only migrates untouched legacy records", () => {
  const original = record("P");
  assert.equal(bindAssignmentPlan(original, "a".repeat(64)), original);
  assert.throws(() => bindAssignmentPlan(original, "b".repeat(64)), /plan changed/);

  const legacyQueued = JSON.parse(JSON.stringify(original)) as Record<string, unknown>;
  delete legacyQueued.planSha256;
  const migrated = bindAssignmentPlan(validateDurableAssignment(legacyQueued), "c".repeat(64));
  assert.equal(migrated.planSha256, "c".repeat(64));
  assert.equal(migrated.revision, original.revision + 1);

  const legacyProgressed = checkpointAssignmentStep(
    startAssignmentStep(transitionAssignment(record("P", [], ["step-one"]), { state: "running", slotHeld: true }), "step-one"), "step-one", 1
  );
  delete (legacyProgressed as { planSha256?: string }).planSha256;
  assert.throws(() => bindAssignmentPlan(legacyProgressed, "c".repeat(64)), /has progressed/);
});


test("legacy schema-v1 migration accepts only pristine queued records and quarantines unverifiable progress", () => {
  const pristine = {
    ...record("LEGACY"),
    schemaVersion: 1,
    state: "queued",
    revision: 4,
    completedStepIds: [],
    nextStepIndex: 0
  };
  const migratedPristine = migrateLegacyDurableAssignment(pristine, ["inspect", "write"]);
  assert.equal(migratedPristine.schemaVersion, 2);
  assert.deepEqual(migratedPristine.declaredStepIds, ["inspect", "write"]);
  assert.equal(migratedPristine.state, "queued");
  assert.equal(migratedPristine.revision, 5);
  assert.equal(migratedPristine.legacyUnverifiedCheckpoint, undefined);

  const progressed = {
    ...pristine,
    state: "running",
    completedStepIds: ["inspect"],
    nextStepIndex: 1,
    activeStepId: "write"
  };
  const quarantined = migrateLegacyDurableAssignment(progressed, ["inspect", "write"]);
  assert.equal(quarantined.state, "failed-awaiting-resolution");
  assert.equal(quarantined.nextStepIndex, 0);
  assert.deepEqual(quarantined.completedStepIds, []);
  assert.deepEqual(quarantined.legacyUnverifiedCheckpoint, {
    completedStepIds: ["inspect"], nextStepIndex: 1, activeStepId: "write"
  });
  assert.throws(
    () => applyLeadEngineerCommand(quarantined, { action: "resolve", assignmentId: "LEGACY", resolution: "resume" }, "King23Melo"),
    /resumption is prohibited/
  );
  const cancelled = applyLeadEngineerCommand(quarantined, { action: "resolve", assignmentId: "LEGACY", resolution: "cancel" }, "King23Melo");
  assert.equal(cancelled.state, "cancelled");
});

test("assignment fingerprint covers the complete validated task envelope", () => {
  const original = {
    taskId: "task-plan",
    operation: "assignment.execute",
    args: { objective: "Prepare release", guidelines: ["Keep changes bounded"], steps: [
      { id: "inspect", instruction: "Inspect", operation: "workspace.status", args: {} },
      { id: "test", instruction: "Test", operation: "workspace.validate", args: { script: "test" } }
    ] }
  };
  const fingerprint = assignmentPlanFingerprint(original);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(assignmentPlanFingerprint(original), fingerprint);
  const reorderedKeys = {
    operation: original.operation,
    args: {
      steps: [
        { args: {}, operation: "workspace.status", instruction: "Inspect", id: "inspect" },
        { args: { script: "test" }, operation: "workspace.validate", instruction: "Test", id: "test" }
      ],
      guidelines: ["Keep changes bounded"],
      objective: "Prepare release"
    },
    taskId: original.taskId
  };
  assert.equal(assignmentPlanFingerprint(reorderedKeys), fingerprint, "object key order is not a semantic plan change");
  assert.notEqual(assignmentPlanFingerprint({ ...original, args: { ...original.args, objective: "Different objective" } }), fingerprint);
  assert.notEqual(assignmentPlanFingerprint({ ...original, args: { ...original.args, steps: [...original.args.steps].reverse() } }), fingerprint);
  assert.notEqual(assignmentPlanFingerprint({ ...original, args: { ...original.args, guidelines: ["Changed constraints"] } }), fingerprint);
});



test("an in-flight step checkpoint cannot overwrite Lead Engineer invalidation", () => {
  const running = startAssignmentStep(transitionAssignment(record("RACE", [], ["write-file"]), {
    state: "running", slotHeld: true
  }), "write-file");
  assert.throws(() => checkpointAssignmentStep(running, "write-file", 2), /durable execution boundary/);
  const accepted = applyLeadEngineerCommand(completedRecord("ACCEPTED"), { action: "accept", assignmentId: "ACCEPTED" }, "King23Melo");
  assert.throws(() => checkpointAssignmentStep(accepted, "write-file", 1), /Cannot checkpoint/);
  const invalidated = invalidateAssignmentForReview(running, "Rejected while an approved step was already executing.");
  const checkpointed = checkpointAssignmentStep(invalidated, "write-file", 1);
  assert.equal(checkpointed.state, "invalidated-dependency-review");
  assert.equal(checkpointed.slotHeld, true);
  assert.equal(checkpointed.activeStepId, undefined);
  assert.equal(checkpointed.nextStepIndex, 1);
  assert.deepEqual(checkpointed.completedStepIds, ["write-file"]);
  assert.equal(countOccupiedSlots([checkpointed]), 1);

  const integrityFailure = transitionAssignment(running, {
    state: "failed-awaiting-resolution", slotHeld: true,
    error: "Assignment integrity failure: task envelope changed."
  });
  const failureCheckpoint = checkpointAssignmentStep(integrityFailure, "write-file", 1);
  assert.equal(failureCheckpoint.state, "failed-awaiting-resolution");
  assert.equal(failureCheckpoint.slotHeld, true);
  assert.equal(failureCheckpoint.nextStepIndex, 1);
  assert.deepEqual(failureCheckpoint.completedStepIds, ["write-file"]);
});

test("integrity drift holds executable assignments and sends completed assignments to review", () => {
  const blocked = persistedState(record("IB"), "blocked");
  const blockedHold = markAssignmentIntegrityFailure(blocked, "blocked task plan changed");
  assert.equal(blockedHold.state, "failed-awaiting-resolution");
  assert.equal(blockedHold.slotHeld, true);
  assert.equal(countOccupiedSlots([blockedHold]), 1);

  const queued = record("IQ");
  const held = markAssignmentIntegrityFailure(queued, "task plan changed");
  assert.equal(held.state, "failed-awaiting-resolution");
  assert.equal(held.slotHeld, true);
  assert.match(held.error ?? "", /integrity failure/);
  assert.equal(countOccupiedSlots([held]), 1);
  assert.equal(markAssignmentIntegrityFailure(held, "task plan changed"), held);

  const completed = persistedState(completedRecord("IC"), "lead-engineer-accepted", { slotHeld: false,
    leadEngineer: { decision: "accepted", actor: "King23Melo", at: new Date().toISOString() }
  });
  const review = markAssignmentIntegrityFailure(completed, "accepted task body was edited");
  assert.equal(review.state, "invalidated-dependency-review");
  assert.equal(review.slotHeld, false);
  assert.equal(countOccupiedSlots([review]), 0);
  assert.match(review.error ?? "", /integrity failure/);

  const cancelled = persistedState(record("IX"), "cancelled", { slotHeld: false, leadEngineer: { decision: "cancelled", actor: "King23Melo", at: new Date().toISOString() } });
  assert.equal(markAssignmentIntegrityFailure(cancelled, "edited after cancellation"), cancelled);
});

test("concurrent rejection and read-only checkpoint preserve whichever durable decision wins", async () => {
  const { MutationLock } = await import("./concurrency.js");
  const lock = new MutationLock();
  const running = startAssignmentStep(transitionAssignment(record("READ-RACE", [], ["inspect"]), {
    state: "running", slotHeld: true
  }), "inspect");
  let durable = running;
  let releaseRead!: () => void;
  const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
  const readStep = (async () => {
    await readGate; // Read-only work runs outside the mutation lock.
    await lock.run(async () => {
      durable = checkpointAssignmentStep(durable, "inspect", 1);
    });
  })();

  // Rejection obtains the lock while the read-only operation is still running.
  await lock.run(async () => {
    durable = invalidateAssignmentForReview(durable, "Rejected while read-only step was active.");
  });
  releaseRead();
  await readStep;

  assert.equal(durable.state, "invalidated-dependency-review");
  assert.equal(durable.nextStepIndex, 1);
  assert.deepEqual(durable.completedStepIds, ["inspect"]);
  assert.equal(durable.slotHeld, true);
});

test("mutating side effect and checkpoint serialize against rejection", async () => {
  const { MutationLock } = await import("./concurrency.js");
  const lock = new MutationLock();
  const running = startAssignmentStep(transitionAssignment(record("WRITE-RACE", [], ["write"]), {
    state: "running", slotHeld: true
  }), "write");
  let durable = running;
  let releaseSideEffect!: () => void;
  const sideEffectGate = new Promise<void>(resolve => { releaseSideEffect = resolve; });
  const mutation = lock.run(async () => {
    await sideEffectGate; // The real agent holds this lock through the side effect.
  });
  const rejection = lock.run(async () => {
    durable = invalidateAssignmentForReview(durable, "Rejected while mutation was in flight.");
  });
  releaseSideEffect();
  await Promise.all([mutation, rejection]);
  await lock.run(async () => {
    durable = checkpointAssignmentStep(durable, "write", 1);
  });

  assert.equal(durable.state, "invalidated-dependency-review");
  assert.equal(durable.nextStepIndex, 1);
  assert.deepEqual(durable.completedStepIds, ["write"]);
  assert.equal(durable.slotHeld, true);
});

test("checkpoint wins the mutation lane first, then rejection preserves its completed-step evidence", async () => {
  const { MutationLock } = await import("./concurrency.js");
  const lock = new MutationLock();
  let durable = startAssignmentStep(transitionAssignment(record("CHECKPOINT-FIRST", [], ["write"]), {
    state: "running", slotHeld: true
  }), "write");
  await lock.run(async () => {
    durable = checkpointAssignmentStep(durable, "write", 1);
  });
  await lock.run(async () => {
    durable = invalidateAssignmentForReview(durable, "Prerequisite rejected after checkpoint.");
  });
  assert.equal(durable.state, "invalidated-dependency-review");
  assert.equal(durable.nextStepIndex, 1);
  assert.deepEqual(durable.completedStepIds, ["write"]);
  assert.equal(durable.activeStepId, undefined);
  assert.equal(countOccupiedSlots([durable]), 1);
});

test("rejection wins the mutation lane first and prevents a waiting mutation from starting", async () => {
  const { MutationLock } = await import("./concurrency.js");
  const lock = new MutationLock();
  let durable = transitionAssignment(record("REJECT-FIRST"), {
    state: "running", slotHeld: true
  });
  let sideEffectStarted = false;
  await lock.run(async () => {
    durable = invalidateAssignmentForReview(durable, "Prerequisite rejected before mutation.");
  });
  await lock.run(async () => {
    if (durable.state !== "running") throw new Error("Assignment invalidated before mutation.");
    sideEffectStarted = true;
  }).catch(() => undefined);
  assert.equal(sideEffectStarted, false);
  assert.equal(durable.state, "invalidated-dependency-review");
  assert.equal(durable.nextStepIndex, 0);
  assert.deepEqual(durable.completedStepIds, []);
  assert.equal(countOccupiedSlots([durable]), 1);
});

test("terminal success publication and rejection have one serialized lifecycle order", async () => {
  const { MutationLock } = await import("./concurrency.js");
  const lock = new MutationLock();
  let durable = checkpointAssignmentStep(
    startAssignmentStep(transitionAssignment(record("REPORT-RACE", [], ["final"]), { state: "running", slotHeld: true }), "final"), "final", 1
  );
  let reportPublished = false;
  let rejectionApplied = false;
  let releaseReport!: () => void;
  const reportGate = new Promise<void>(resolve => { releaseReport = resolve; });

  const terminal = lock.run(async () => {
    durable = markAssignmentSucceeded(durable);
    await reportGate; // The final externally visible result is posted while holding the lane.
    reportPublished = true;
  });
  const rejection = lock.run(async () => {
    assert.equal(reportPublished, true, "rejection must wait for terminal result publication");
    durable = invalidateAssignmentForReview(durable, "Rejected after terminal result publication.");
    rejectionApplied = true;
  });
  releaseReport();
  await Promise.all([terminal, rejection]);
  assert.equal(reportPublished, true);
  assert.equal(rejectionApplied, true);
  assert.equal(durable.state, "invalidated-dependency-review");
  assert.equal(durable.nextStepIndex, 1);
  assert.deepEqual(durable.completedStepIds, ["final"]);
});


test("durable assignment identity rejects stale task IDs, assignment IDs, workspace roots and envelope revisions", () => {
  const bound = makeDurableAssignment({
    assignmentId: "identity-assignment",
    issueNumber: 44,
    taskId: "identity-task",
    dependsOn: [],
    planSha256: "d".repeat(64),
    declaredStepIds: ["inspect"],
    expectedWorkspaceRoot: "C:\\Arvelo",
    envelopeRevision: 3
  });
  const expected = {
    assignmentId: "identity-assignment",
    issueNumber: 44,
    taskId: "identity-task",
    dependsOn: [],
    expectedWorkspaceRoot: "C:\\Arvelo",
    envelopeRevision: 3
  };
  assert.doesNotThrow(() => assertAssignmentEnvelopeIdentity(bound, expected));
  assert.throws(() => assertAssignmentEnvelopeIdentity(bound, { ...expected, taskId: "stale-task" }), /identity.*changed/);
  assert.throws(() => assertAssignmentEnvelopeIdentity(bound, { ...expected, assignmentId: "unrelated-assignment" }), /identity.*changed/);
  assert.throws(() => assertAssignmentEnvelopeIdentity(bound, { ...expected, expectedWorkspaceRoot: "C:\\Other" }), /identity.*changed/);
  assert.throws(() => assertAssignmentEnvelopeIdentity(bound, { ...expected, envelopeRevision: 4 }), /identity.*changed/);
});

test("missing durable state cannot be reinitialized after assignment progress markers", () => {
  assert.throws(
    () => assertAssignmentCanInitialize(false, false, [], true),
    /refusing to reinitialize/
  );
});

test("progress marker detection recognises persisted execution evidence", () => {
  assert.equal(hasAssignmentProgressMarker([
    "<!-- bridge-assignment-started:task-1 -->"
  ]), true);
  assert.equal(hasAssignmentProgressMarker([
    "<!-- bridge-step-result:task-1:inspect -->"
  ]), true);
  assert.equal(hasAssignmentProgressMarker([
    "ordinary discussion without a lifecycle marker"
  ]), false);
});


test("deliberate test checkpoint pause is durable, holds its slot, and requires explicit resolution", () => {
  const running = checkpointAssignmentStep(
    startAssignmentStep(transitionAssignment(record("PAUSE", [], ["step-one", "step-two"]), { state: "running", slotHeld: true }), "step-one"), "step-one", 1
  );
  const paused = pauseAssignmentAtCheckpoint(running, 1);
  assert.equal(validateDurableAssignment(JSON.parse(JSON.stringify(paused))).state, "paused-at-checkpoint");
  assert.equal(countOccupiedSlots([paused]), 1);
  assert.throws(() => applyLeadEngineerCommand(paused, { action: "accept", assignmentId: "PAUSE" }, "King23Melo"));
  const resumed = applyLeadEngineerCommand(paused, { action: "resolve", assignmentId: "PAUSE", resolution: "resume" }, "King23Melo");
  assert.equal(resumed.state, "reopened-ready-to-resume");
  assert.equal(resumed.pausedAtCheckpoint, undefined);
  assert.equal(resumed.nextStepIndex, 1);
  assert.deepEqual(resumed.completedStepIds, ["step-one"]);
  assert.equal(countOccupiedSlots([resumed]), 0);
  const cancelled = applyLeadEngineerCommand(paused, { action: "resolve", assignmentId: "PAUSE", resolution: "cancel" }, "King23Melo");
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.slotHeld, false);
});


test("immutable declared step plan rejects skipped, reordered, repeated, and direct checkpoint edits", () => {
  const running = transitionAssignment(record("ORDER", [], ["inspect", "write", "verify"]), { state: "running", slotHeld: true });
  assert.throws(() => checkpointAssignmentStep(running, "write", 1), /exact next declared step/);
  const inspected = checkpointAssignmentStep(startAssignmentStep(running, "inspect"), "inspect", 1);
  assert.equal(Object.isFrozen(inspected.declaredStepIds), true);
  assert.equal(Object.isFrozen(inspected.completedStepIds), true);
  assert.throws(() => (inspected.declaredStepIds as string[]).push("tampered"), TypeError);
  assert.throws(() => checkpointAssignmentStep(inspected, "inspect", 2), /exact next declared step/);
  assert.throws(() => checkpointAssignmentStep(inspected, "verify", 2), /exact next declared step/);
  assert.throws(() => transitionAssignment(inspected, { nextStepIndex: 2 } as never), /Only lifecycle metadata may be changed/);
  assert.throws(() => transitionAssignment(inspected, { declaredStepIds: ["inspect", "verify", "write"] } as never), /Only lifecycle metadata may be changed/);
  assert.throws(() => transitionAssignment(inspected, { declaredStepIdsSha256: "0".repeat(64) } as never), /Only lifecycle metadata may be changed/);
  assert.throws(() => transitionAssignment(inspected, { completedStepIds: ["inspect", "write"] } as never), /Only lifecycle metadata may be changed/);
  assert.throws(() => transitionAssignment(inspected, { activeStepId: "write" } as never), /Only lifecycle metadata may be changed/);
  assert.throws(() => transitionAssignment(inspected, { failedStepId: "write" } as never), /Only lifecycle metadata may be changed/);
  assert.throws(() => startAssignmentStep(inspected, "verify"), /exact next declared step/);
  assert.throws(() => validateDurableAssignment({ ...inspected, completedStepIds: ["write"] }));
  assert.throws(() => validateDurableAssignment({ ...inspected, declaredStepIds: ["inspect", "verify", "write"] }));
});

test("worker success, persisted success, and Lead Engineer acceptance require the complete declared plan", () => {
  const partial = checkpointAssignmentStep(
    startAssignmentStep(transitionAssignment(record("INCOMPLETE", [], ["first", "second"]), { state: "running", slotHeld: true }), "first"),
    "first", 1
  );
  assert.throws(
    () => markAssignmentSucceeded(partial),
    /every declared step/
  );
  const forgedSuccess = { ...partial, state: "agent-succeeded-awaiting-review" } as never;
  assert.throws(
    () => validateDurableAssignment(forgedSuccess),
    /schema validation/
  );
  assert.throws(
    () => applyLeadEngineerCommand(forgedSuccess, { action: "accept", assignmentId: "INCOMPLETE" }, "King23Melo"),
    /every declared assignment step/
  );
});

test("central transition graph rejects every unlisted state change and permits every declared edge", () => {
  const states = [
    "queued", "blocked", "running", "paused-at-checkpoint",
    "agent-succeeded-awaiting-review", "lead-engineer-accepted",
    "failed-awaiting-resolution", "reopened-ready-to-resume",
    "invalidated-dependency-review", "cancelled"
  ] as const;
  const source = (state: typeof states[number]) => {
    const id = "GRAPH-" + state.replace(/[^A-Za-z0-9]/g, "-");
    const base = record(id, [], ["complete"]);
    const running = transitionAssignment(base, { state: "running", slotHeld: true });
    const checkpointed = checkpointAssignmentStep(startAssignmentStep(running, "complete"), "complete", 1);
    switch (state) {
      case "queued": return base;
      case "blocked": return persistedState(base, "blocked");
      case "running": return running;
      case "paused-at-checkpoint": return pauseAssignmentAtCheckpoint(checkpointed, 1);
      case "agent-succeeded-awaiting-review": return markAssignmentSucceeded(checkpointed);
      case "lead-engineer-accepted": return applyLeadEngineerCommand(markAssignmentSucceeded(checkpointed), { action: "accept", assignmentId: id }, "King23Melo");
      case "failed-awaiting-resolution": return failAssignment(running, "test failure");
      case "reopened-ready-to-resume": return applyLeadEngineerCommand(failAssignment(running, "test failure"), { action: "resolve", assignmentId: id, resolution: "resume" }, "King23Melo");
      case "invalidated-dependency-review": return invalidateAssignmentForReview(running, "test invalidation");
      case "cancelled": return applyLeadEngineerCommand(failAssignment(running, "test failure"), { action: "resolve", assignmentId: id, resolution: "cancel" }, "King23Melo");
    }
  };
  for (const from of states) {
    for (const to of states) {
      const allowed = isAllowedAssignmentTransition(from, to);
      const privilegedTargets = new Set(["paused-at-checkpoint", "agent-succeeded-awaiting-review", "lead-engineer-accepted", "reopened-ready-to-resume", "invalidated-dependency-review", "cancelled"]);
      const genericAllowed = allowed && (from === to || !privilegedTargets.has(to));
      assert.equal(genericAllowed, (() => {
        try { transitionAssignment(source(from), { state: to }); return true; }
        catch { return false; }
      })(), `generic authority boundary disagrees for ${from} -> ${to}`);
      if (!allowed) {
        assert.throws(
          () => transitionAssignment(source(from), { state: to }),
          new RegExp(`Illegal assignment lifecycle transition: ${from} -> ${to}`)
        );
      } else if (from !== to && privilegedTargets.has(to)) {
        assert.throws(() => transitionAssignment(source(from), { state: to }), /requires its dedicated operation/);
      }
    }
  }
});

test("queued assignments cannot jump directly to agent success, Lead Engineer acceptance, or resume", () => {
  const queued = record("NO-SKIP");
  for (const state of ["agent-succeeded-awaiting-review", "lead-engineer-accepted", "reopened-ready-to-resume", "paused-at-checkpoint"] as const) {
    assert.throws(
      () => transitionAssignment(queued, { state }),
      /Illegal assignment lifecycle transition/
    );
  }
});


test("generic lifecycle transitions cannot mutate immutable identity, plan, or checkpoint fields", () => {
  const running = transitionAssignment(record("IMMUTABLE", [], ["inspect", "write"]), {
    state: "running", slotHeld: true
  });
  const protectedPatches: Array<Record<string, unknown>> = [
    { schemaVersion: 1 },
    { assignmentId: "other-assignment" },
    { issueNumber: 9999 },
    { taskId: "other-task" },
    { dependsOn: ["other-dependency"] },
    { declaredStepIds: ["write", "inspect"] },
    { declaredStepIdsSha256: "b".repeat(64) },
    { planSha256: "c".repeat(64) },
    { expectedWorkspaceRoot: "/other/workspace" },
    { envelopeRevision: 99 },
    { completedStepIds: ["inspect"] },
    { nextStepIndex: 1 },
    { activeStepId: "inspect" },
    { failedStepId: "inspect" },
    { pausedAtCheckpoint: 1 },
    { legacyUnverifiedCheckpoint: { completedStepIds: [], nextStepIndex: 0 } }
  ];
  for (const patch of protectedPatches) {
    assert.throws(
      () => transitionAssignment(running, patch as never),
      /Only lifecycle metadata may be changed/
    );
  }
  assert.equal(running.assignmentId, "IMMUTABLE");
  assert.equal(running.issueNumber, "IMMUTABLE".charCodeAt(0));
  assert.equal(running.taskId, "task-IMMUTABLE");
  assert.deepEqual(running.dependsOn, []);
  assert.deepEqual(running.declaredStepIds, ["inspect", "write"]);
  assert.equal(running.planSha256, "a".repeat(64));
  assert.equal(running.expectedWorkspaceRoot, undefined);
  assert.equal(running.envelopeRevision, undefined);
  assert.equal(running.nextStepIndex, 0);
  assert.equal(running.pausedAtCheckpoint, undefined);
});

test("checkpoint pause helper accepts only the current durable prefix with no active step", () => {
  const running = transitionAssignment(record("PAUSE-BOUNDARY", [], ["one", "two"]), {
    state: "running", slotHeld: true
  });
  assert.throws(() => pauseAssignmentAtCheckpoint(running, 1), /current durable checkpoint/);
  const first = checkpointAssignmentStep(startAssignmentStep(running, "one"), "one", 1);
  const paused = pauseAssignmentAtCheckpoint(first, 1);
  assert.equal(paused.state, "paused-at-checkpoint");
  assert.equal(paused.pausedAtCheckpoint, 1);
  assert.equal(paused.nextStepIndex, 1);
  assert.throws(() => pauseAssignmentAtCheckpoint(startAssignmentStep(first, "two"), 1), /current durable checkpoint/);
});
