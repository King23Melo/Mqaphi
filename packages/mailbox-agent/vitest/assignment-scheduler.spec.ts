import { describe, expect, it } from "vitest";
import {
  evaluateAssignment,
  selectEligibleAssignments,
  type AssignmentRecord
} from "../src/assignment-scheduler.js";

describe("Mqaphi assignment scheduler qualification", () => {
  it("keeps dependent work blocked until the prerequisite is Lead Engineer accepted", () => {
    const prerequisite: AssignmentRecord = {
      id: "prerequisite",
      dependsOn: [],
      state: "agent-succeeded-awaiting-review"
    };
    const dependent: AssignmentRecord = {
      id: "dependent",
      dependsOn: ["prerequisite"],
      state: "queued"
    };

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

  it("selects at most three independent assignments even when four are queued", () => {
    const records: AssignmentRecord[] = ["one", "two", "three", "four"].map(id => ({
      id,
      dependsOn: [],
      state: "queued"
    }));
    expect(selectEligibleAssignments(records, 3).map(record => record.id)).toEqual(["one", "two", "three"]);
  });

  it("rejects scheduler capacity outside the global three-slot limit", () => {
    expect(() => selectEligibleAssignments([], 4)).toThrow(/integer from 0 to 3/);
  });
});
