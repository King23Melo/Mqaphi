import { describe, expect, it } from "vitest";
import {
  evaluateAssignment,
  invalidateDependents,
  selectEligibleAssignments,
  validateDependencyGraph,
  type AssignmentRecord,
  type AssignmentState
} from "../src/assignment-scheduler.js";

function assignment(id: string, state: AssignmentState = "queued", dependsOn: string[] = []): AssignmentRecord {
  return { id, state, dependsOn };
}

describe("Mqaphi assignment scheduler qualification", () => {
  it("keeps dependent work blocked until the prerequisite is Lead Engineer accepted", () => {
    const prerequisite = assignment("prerequisite", "agent-succeeded-awaiting-review");
    const dependent = assignment("dependent", "queued", ["prerequisite"]);

    expect(evaluateAssignment(dependent, [prerequisite, dependent])).toMatchObject({
      eligible: false,
      blockedBy: ["prerequisite"]
    });
    prerequisite.state = "lead-engineer-accepted";
    expect(evaluateAssignment(dependent, [prerequisite, dependent])).toMatchObject({
      eligible: true,
      blockedBy: []
    });
  });

  it("does not treat execution success, running or other non-accepted states as dependency acceptance", () => {
    const nonAccepted: AssignmentState[] = [
      "queued",
      "blocked",
      "running",
      "paused-at-checkpoint",
      "agent-succeeded-awaiting-review",
      "failed-awaiting-resolution",
      "reopened-ready-to-resume",
      "invalidated-dependency-review"
    ];
    for (const state of nonAccepted) {
      const prerequisite = assignment("prerequisite", state);
      const dependent = assignment("dependent", "queued", ["prerequisite"]);
      expect(evaluateAssignment(dependent, [prerequisite, dependent]).eligible).toBe(false);
    }
  });

  it("requires explicit resume for paused assignments and resolution for held failures", () => {
    expect(evaluateAssignment(assignment("paused", "paused-at-checkpoint"), []).reason).toMatch(/paused/);
    expect(evaluateAssignment(assignment("failed", "failed-awaiting-resolution"), []).reason).toMatch(/resolution/);
    expect(evaluateAssignment(assignment("invalidated", "invalidated-dependency-review"), []).reason).toMatch(/review/);
  });

  it("allows a reopened assignment only when all prerequisites are accepted", () => {
    const prerequisite = assignment("prerequisite", "lead-engineer-accepted");
    const reopened = assignment("reopened", "reopened-ready-to-resume", ["prerequisite"]);
    expect(evaluateAssignment(reopened, [prerequisite, reopened]).eligible).toBe(true);
    prerequisite.state = "agent-succeeded-awaiting-review";
    expect(evaluateAssignment(reopened, [prerequisite, reopened]).eligible).toBe(false);
  });

  it("blocks missing prerequisites without stopping unrelated eligible work", () => {
    const missing = assignment("missing-dependent", "queued", ["not-present"]);
    const independent = assignment("independent");
    expect(evaluateAssignment(missing, [missing, independent])).toMatchObject({
      eligible: false,
      blockedBy: ["not-present"]
    });
    expect(selectEligibleAssignments([missing, independent], 3).map(item => item.id)).toEqual(["independent"]);
  });

  it("selects no more than the available capacity with deterministic ID tie-breaking", () => {
    const prerequisite = assignment("prerequisite", "lead-engineer-accepted");
    const records = [
      assignment("blocked", "queued", ["unknown"]),
      assignment("one"),
      assignment("two", "reopened-ready-to-resume", ["prerequisite"]),
      assignment("three"),
      assignment("four")
    ];
    expect(selectEligibleAssignments(records, 0)).toEqual([]);
    expect(selectEligibleAssignments(records, 1).map(item => item.id)).toEqual(["four"]);
    expect(selectEligibleAssignments([prerequisite, ...records], 2).map(item => item.id)).toEqual(["four", "one"]);
    expect(selectEligibleAssignments([prerequisite, ...records], 3).map(item => item.id)).toEqual(["four", "one", "three"]);
  });

  it("rejects capacity outside the global three-slot limit", () => {
    for (const capacity of [-1, 1.5, 4, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => selectEligibleAssignments([], capacity)).toThrow(/integer from 0 to 3/);
    }
  });

  it("rejects malformed, duplicate and self-referencing assignment identities", () => {
    expect(() => validateDependencyGraph([assignment("../escape")])).toThrow(/Invalid assignment ID/);
    expect(() => validateDependencyGraph([assignment("same"), assignment("same")])).toThrow(/Duplicate assignment ID/);
    expect(() => validateDependencyGraph([assignment("self", "queued", ["self"])] )).toThrow(/cannot depend on itself/);
  });

  it("rejects unknown and repeated dependencies unless missing dependencies are explicitly allowed", () => {
    const unknown = assignment("child", "queued", ["missing"]);
    expect(() => validateDependencyGraph([unknown])).toThrow(/unknown dependency/);
    expect(() => validateDependencyGraph([unknown], { allowMissingDependencies: true })).not.toThrow();
    expect(() => validateDependencyGraph([assignment("child", "queued", ["parent", "parent"])], { allowMissingDependencies: true }))
      .toThrow(/repeats dependency/);
  });

  it("rejects dependency cycles", () => {
    const one = assignment("one", "queued", ["two"]);
    const two = assignment("two", "queued", ["three"]);
    const three = assignment("three", "queued", ["one"]);
    expect(() => validateDependencyGraph([one, two, three])).toThrow(/Dependency cycle detected/);
  });

  it("invalidates the complete transitive dependent chain and preserves unrelated records", () => {
    const records = [
      assignment("rejected", "failed-awaiting-resolution"),
      assignment("child", "queued", ["rejected"]),
      assignment("grandchild", "queued", ["child"]),
      assignment("unrelated")
    ];
    const result = invalidateDependents(records, "rejected");
    expect(result.map(item => [item.id, item.state])).toEqual([
      ["rejected", "invalidated-dependency-review"],
      ["child", "invalidated-dependency-review"],
      ["grandchild", "invalidated-dependency-review"],
      ["unrelated", "queued"]
    ]);
    expect(result[3]).not.toBe(records[3]);
    expect(records[1]?.state).toBe("queued");
  });

  it("rejects invalidation for an unknown assignment and validates the graph first", () => {
    expect(() => invalidateDependents([assignment("one")], "missing")).toThrow(/Unknown rejected assignment/);
    expect(() => invalidateDependents([
      assignment("one", "queued", ["two"]),
      assignment("two", "queued", ["one"])
    ], "one")).toThrow(/Dependency cycle detected/);
  });
});
