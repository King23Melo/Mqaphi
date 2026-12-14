import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAssignment, invalidateDependents, selectEligibleAssignments, validateDependencyGraph, type AssignmentRecord } from "./assignment-scheduler.js";

const item = (id: string, dependsOn: string[] = [], state: AssignmentRecord["state"] = "queued"): AssignmentRecord => ({ id, dependsOn, state });

test("scheduler fills three slots and never selects a fourth", () => {
  const records = [item("A"), item("B"), item("C"), item("D")];
  assert.deepEqual(selectEligibleAssignments(records, 3).map(x => x.id), ["A", "B", "C"]);
  assert.deepEqual(selectEligibleAssignments(records, 0), []);
});

test("dependent remains blocked while prerequisite is queued, running, or awaiting Lead Engineer review", () => {
  for (const state of ["queued", "running", "agent-succeeded-awaiting-review"] as const) {
    const records = [item("A", [], state), item("B", ["A"])];
    const decision = evaluateAssignment(records[1]!, records);
    assert.equal(decision.eligible, false, `unexpected eligibility with parent state ${state}`);
    assert.deepEqual(decision.blockedBy, ["A"]);
    assert.equal(selectEligibleAssignments(records, 1).some(record => record.id === "B"), false);
  }
});

test("dependency unlocks only after prerequisite is Lead Engineer accepted", () => {
  const records = [item("A", [], "lead-engineer-accepted"), item("B", ["A"])];
  assert.equal(evaluateAssignment(records[1]!, records).eligible, true);
  assert.deepEqual(selectEligibleAssignments(records, 1).map(x => x.id), ["B"]);
});

test("failed prerequisite blocks dependent work even with free capacity", () => {
  const records = [item("A", [], "failed-awaiting-resolution"), item("B", ["A"])];
  const decision = evaluateAssignment(records[1]!, records);
  assert.equal(decision.eligible, false);
  assert.deepEqual(decision.blockedBy, ["A"]);
});

test("transitive dependencies require every prerequisite to be Lead Engineer accepted", () => {
  const records = [item("A", [], "lead-engineer-accepted"), item("B", ["A"], "agent-succeeded-awaiting-review"), item("C", ["B"])];
  assert.equal(evaluateAssignment(records[2]!, records).eligible, false);
  records[1]!.state = "lead-engineer-accepted";
  assert.equal(evaluateAssignment(records[2]!, records).eligible, true);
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


test("missing prerequisites block only the affected assignment and do not stop independent scheduling", () => {
  const records = [item("ORPHAN", ["identity-that-no-longer-exists"]), item("INDEPENDENT")];
  const decision = evaluateAssignment(records[0]!, records);
  assert.equal(decision.eligible, false);
  assert.deepEqual(decision.blockedBy, ["identity-that-no-longer-exists"]);
  assert.match(decision.reason, /must exist/);
  assert.deepEqual(selectEligibleAssignments(records, 1).map(record => record.id), ["INDEPENDENT"]);
});

test("agent success and Lead Engineer acceptance remain distinct lifecycle states", () => {
  const records = [item("A", [], "agent-succeeded-awaiting-review"), item("B", ["A"])];
  assert.equal(evaluateAssignment(records[1]!, records).eligible, false);
  records[0]!.state = "lead-engineer-accepted";
  assert.equal(evaluateAssignment(records[1]!, records).eligible, true);
});

test("failed assignment remains blocked until Lead Engineer resolution", () => {
  const failed = item("A", [], "failed-awaiting-resolution");
  assert.equal(evaluateAssignment(failed, [failed]).eligible, false);
  failed.state = "reopened-ready-to-resume";
  assert.equal(evaluateAssignment(failed, [failed]).eligible, true);
});

test("accepted prerequisite automatically makes its dependent the next eligible refill", () => {
  const records = [item("A", [], "lead-engineer-accepted"), item("B", ["A"]), item("C")];
  assert.deepEqual(selectEligibleAssignments(records, 1).map(x => x.id), ["B"]);
});

test("a failed assignment consumes one logical slot while independent work can refill remaining capacity", () => {
  const records = [item("A", [], "failed-awaiting-resolution"), item("B"), item("C"), item("D")];
  assert.deepEqual(selectEligibleAssignments(records, 2).map(x => x.id), ["B", "C"]);
});
