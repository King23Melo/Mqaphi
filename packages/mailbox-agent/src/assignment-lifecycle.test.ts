import test from "node:test";
import assert from "node:assert/strict";
import { applyLeadEngineerCommand, countOccupiedSlots, invalidateDurableDependents, makeDurableAssignment, parseLeadEngineerCommand, recoverInterruptedAssignment, transitionAssignment, validateDurableAssignment, validateAssignmentCollection } from "./assignment-lifecycle.js";

const record = (id: string, deps: string[] = []) => makeDurableAssignment({ assignmentId: id, issueNumber: id.charCodeAt(0), taskId: "task-" + id, dependsOn: deps });

test("durable records validate and reconstruct revisioned state", () => {
  const a = transitionAssignment(record("A"), { state: "running", startedAt: new Date().toISOString(), nextStepIndex: 2, completedStepIds: ["one","two"] });
  assert.equal(validateDurableAssignment(JSON.parse(JSON.stringify(a))).nextStepIndex, 2);
  assert.throws(() => validateDurableAssignment({ ...a, revision: 0 }));
  assert.throws(() => validateAssignmentCollection([a, a]), /Duplicate durable assignment/);
});

test("Lead Engineer commands parse strictly and reject incomplete reject/resolve", () => {
  assert.deepEqual(parseLeadEngineerCommand("/bridge accept A"), { action: "accept", assignmentId: "A" });
  assert.deepEqual(parseLeadEngineerCommand("/bridge reject A -- evidence failed"), { action: "reject", assignmentId: "A", reason: "evidence failed" });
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
  const done = transitionAssignment(record("A"), { state: "agent-succeeded-awaiting-review" });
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
  const a = transitionAssignment(record("A"), { state: "agent-succeeded-awaiting-review" });
  const b = transitionAssignment(record("B", ["A"]), { state: "queued" });
  const c = transitionAssignment(record("C", ["B"]), { state: "running", slotHeld: true });
  const d = record("D");
  const result = invalidateDurableDependents([a,b,c,d], "A");
  assert.deepEqual(result.map(x => x.state), ["invalidated-dependency-review","invalidated-dependency-review","invalidated-dependency-review","queued"]);
  assert.equal(countOccupiedSlots(result), 1);
});

test("resume only changes lifecycle state; checkpoints remain intact", () => {
  const failed = transitionAssignment(record("A"), { state: "failed-awaiting-resolution", nextStepIndex: 2, completedStepIds: ["s1","s2"], failedStepId: "s3" });
  const resumed = applyLeadEngineerCommand(failed, { action: "resolve", assignmentId: "A", resolution: "resume" }, "King23Melo");
  assert.equal(resumed.nextStepIndex, 2);
  assert.deepEqual(resumed.completedStepIds, ["s1","s2"]);
});

test("queued invalidated dependents do not consume execution slots", () => {
  const a = transitionAssignment(record("A"), { state: "agent-succeeded-awaiting-review" });
  const b = record("B", ["A"]);
  const result = invalidateDurableDependents([a, b], "A");
  assert.equal(result[0]!.state, "invalidated-dependency-review");
  assert.equal(result[1]!.state, "invalidated-dependency-review");
  assert.equal(countOccupiedSlots(result), 0);
});

test("process restart converts running work to held failure without losing checkpoints", () => {
  const running = transitionAssignment(record("R"), {
    state: "running",
    slotHeld: true,
    startedAt: new Date().toISOString(),
    nextStepIndex: 2,
    completedStepIds: ["inspect", "prepare"],
  });

  const inFlight = transitionAssignment(running, { activeStepId: "write-config" });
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
  const running = transitionAssignment(record("I"), { state: "running", slotHeld: true });
  const inFlight = transitionAssignment(running, { activeStepId: "create-file" });
  assert.equal(inFlight.activeStepId, "create-file");
  const checkpointed = transitionAssignment(inFlight, {
    activeStepId: undefined,
    failedStepId: undefined,
    nextStepIndex: 1,
    completedStepIds: ["create-file"]
  });
  assert.equal(checkpointed.activeStepId, undefined);
  assert.equal(checkpointed.failedStepId, undefined);
  assert.equal(checkpointed.nextStepIndex, 1);
  assert.deepEqual(checkpointed.completedStepIds, ["create-file"]);
});

test("process restart leaves completed and queued assignments unchanged", () => {
  const queued = record("Q");
  const completed = transitionAssignment(record("D"), { state: "agent-succeeded-awaiting-review", slotHeld: false });
  assert.equal(recoverInterruptedAssignment(queued), queued);
  assert.equal(recoverInterruptedAssignment(completed), completed);
});
