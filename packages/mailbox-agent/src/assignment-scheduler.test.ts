import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAssignment, invalidateDependents, selectEligibleAssignments, validateDependencyGraph, type AssignmentRecord } from "./assignment-scheduler.js";

const item = (id: string, dependsOn: string[] = [], state: AssignmentRecord["state"] = "queued"): AssignmentRecord => ({ id, dependsOn, state });

test("scheduler fills three slots and never selects a fourth", () => {
  const records = [item("A"), item("B"), item("C"), item("D")];
  assert.deepEqual(selectEligibleAssignments(records, 3).map(x => x.id), ["A", "B", "C"]);
  assert.deepEqual(selectEligibleAssignments(records, 0), []);
});

test("blocked dependency is skipped in favour of independent queued work", () => {
  const records = [item("A", [], "failed-awaiting-resolution"), item("B", ["A"]), item("C"), item("D")];
  assert.deepEqual(selectEligibleAssignments(records, 1).map(x => x.id), ["C"]);
  assert.deepEqual(evaluateAssignment(records[1]!, records).blockedBy, ["A"]);
});

test("dependency unlocks after prerequisite reaches verified agent success", () => {
  const records = [item("A", [], "agent-succeeded-awaiting-review"), item("B", ["A"])];
  assert.equal(evaluateAssignment(records[1]!, records).eligible, true);
});

test("failed prerequisite blocks dependent work even with free capacity", () => {
  const records = [item("A", [], "failed-awaiting-resolution"), item("B", ["A"])];
  const decision = evaluateAssignment(records[1]!, records);
  assert.equal(decision.eligible, false);
  assert.deepEqual(decision.blockedBy, ["A"]);
});

test("transitive dependencies unlock only when every prerequisite succeeds", () => {
  const records = [item("A", [], "lead-engineer-accepted"), item("B", ["A"], "agent-succeeded-awaiting-review"), item("C", ["B"])];
  assert.equal(evaluateAssignment(records[2]!, records).eligible, true);
  records[1]!.state = "failed-awaiting-resolution";
  assert.equal(evaluateAssignment(records[2]!, records).eligible, false);
});

test("Lead Engineer rejection invalidates all downstream dependents transitively", () => {
  const records = [item("A", [], "agent-succeeded-awaiting-review"), item("B", ["A"], "running"), item("C", ["B"], "queued"), item("D")];
  const result = invalidateDependents(records, "A");
  assert.deepEqual(result.map(x => x.state), ["invalidated-dependency-review", "invalidated-dependency-review", "invalidated-dependency-review", "queued"]);
});

test("unknown dependencies, self-dependencies, duplicate IDs and cycles are rejected", () => {
  assert.throws(() => validateDependencyGraph([item("A", ["missing"])]), /unknown dependency/);
  assert.throws(() => validateDependencyGraph([item("A", ["A"])]), /cannot depend on itself/);
  assert.throws(() => validateDependencyGraph([item("A"), item("A")]), /Duplicate assignment ID/);
  assert.throws(() => validateDependencyGraph([item("A", ["B"]), item("B", ["A"])]), /cycle detected/);
});

test("Lead Engineer review is distinct from agent success and is not required to unlock dependencies", () => {
  const records = [item("A", [], "agent-succeeded-awaiting-review"), item("B", ["A"])];
  assert.equal(evaluateAssignment(records[1]!, records).eligible, true);
  records[0]!.state = "lead-engineer-accepted";
  assert.equal(evaluateAssignment(records[1]!, records).eligible, true);
});

test("failed assignment remains in a blocked state until Lead Engineer resolution", () => {
  const failed = item("A", [], "failed-awaiting-resolution");
  assert.equal(evaluateAssignment(failed, [failed]).eligible, false);
  failed.state = "reopened-ready-to-resume";
  assert.equal(evaluateAssignment(failed, [failed]).eligible, true);
});

test("successful completion automatically makes a dependent the next eligible refill", () => {
  const records = [item("A", [], "agent-succeeded-awaiting-review"), item("B", ["A"]), item("C")];
  assert.deepEqual(selectEligibleAssignments(records, 1).map(x => x.id), ["B"]);
});

test("a failed assignment consumes one logical slot while independent work can refill remaining capacity", () => {
  const records = [item("A", [], "failed-awaiting-resolution"), item("B"), item("C"), item("D")];
  assert.deepEqual(selectEligibleAssignments(records, 2).map(x => x.id), ["B", "C"]);
});
