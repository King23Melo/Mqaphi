import test from "node:test";
import assert from "node:assert/strict";
import { parseDashboardSnapshot } from "../src/dashboard-snapshot.js";

const common = {
  type: "dashboard_snapshot",
  recordedAt: "2026-12-24T18:00:00.000Z",
  workspaceRoot: "C:/Mqaphi-Test-Workspace",
  gitBranch: "qualification",
  workspaceFilesChanged: []
};
const diagnosis = {
  category: "validation",
  retryable: false,
  severity: "high",
  summary: "Validation failed",
  recommendedAction: "Inspect the failed validation step"
};
const assignment = {
  assignmentId: "assignment-17",
  issueNumber: 17,
  state: "running",
  checkpoint: 1,
  totalSteps: 2,
  currentStepId: "validate",
  completedStepIds: ["inspect"],
  dependsOn: [],
  slotHeld: true,
  startedAt: "2026-12-24T17:59:00.000Z",
  lastActivityAt: "2026-12-24T18:00:00.000Z",
  elapsedMs: 60000,
  validationStepIds: ["validate"],
  failedStepId: undefined,
  error: undefined,
  failureDiagnosis: diagnosis
};
function available(overrides: Record<string, unknown> = {}) {
  return {
    ...common,
    availability: "available",
    maxSlots: 3,
    occupiedSlots: 1,
    pendingApprovals: 0,
    assignments: [assignment],
    ...overrides
  };
}

test("accepts an unavailable snapshot only when all stale capacity and assignment data is suppressed", () => {
  const parsed = parseDashboardSnapshot({
    ...common, availability: "unavailable", unavailableReason: "mailbox-poll-failed",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: []
  });
  assert.equal(parsed?.availability, "unavailable");
  assert.deepEqual(parsed?.assignments, []);
});

test("rejects unavailable snapshots that retain stale assignment rows or capacity", () => {
  assert.equal(parseDashboardSnapshot({
    ...common, availability: "unavailable", unavailableReason: "poll failed",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: [assignment]
  }), undefined);
  assert.equal(parseDashboardSnapshot({
    ...common, availability: "unavailable", unavailableReason: "poll failed",
    maxSlots: 3, occupiedSlots: 1, pendingApprovals: null, assignments: []
  }), undefined);
});

test("accepts a representative assignment emitted by the mailbox agent", () => {
  const parsed = parseDashboardSnapshot(available());
  assert.equal(parsed?.assignments[0]?.assignmentId, "assignment-17");
  assert.equal(parsed?.assignments[0]?.failureDiagnosis?.category, "validation");
});

test("rejects malformed assignment entries and missing required fields", () => {
  const malformed = [
    null, "assignment",
    { ...assignment, dependsOn: undefined },
    { ...assignment, validationStepIds: null },
    { ...assignment, completedStepIds: "inspect" },
    { ...assignment, slotHeld: "true" },
    { ...assignment, issueNumber: 1.5 },
    { ...assignment, checkpoint: 3 },
    { ...assignment, totalSteps: -1 },
    { ...assignment, failureDiagnosis: { ...diagnosis, retryable: "no" } },
    { ...assignment, failureDiagnosis: "invalid" },
    { ...assignment, elapsedMs: -1 },
    { ...assignment, currentStepId: 42 }
  ];
  for (const item of malformed) {
    assert.equal(parseDashboardSnapshot(available({ assignments: [item] })), undefined);
  }
});

test("rejects malformed workspace file arrays and isolation records", () => {
  assert.equal(parseDashboardSnapshot(available({ workspaceFilesChanged: ["ok", 7] })), undefined);
  assert.equal(parseDashboardSnapshot(available({ isolation: { state: "ready", enabled: true, executionAvailable: true, blockers: [null] } })), undefined);
});

test("rejects invalid timestamps, capacity bounds, and unavailable reasons", () => {
  assert.equal(parseDashboardSnapshot(available({ recordedAt: "not-a-date" })), undefined);
  assert.equal(parseDashboardSnapshot(available({ maxSlots: 0 })), undefined);
  assert.equal(parseDashboardSnapshot(available({ occupiedSlots: 4 })), undefined);
  assert.equal(parseDashboardSnapshot({
    ...common, availability: "unavailable", unavailableReason: " ",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: []
  }), undefined);
});

test("accepts populated to unavailable to recovered snapshot generations without retaining stale rows", () => {
  const populated = parseDashboardSnapshot(available());
  const unavailable = parseDashboardSnapshot({
    ...common, availability: "unavailable", unavailableReason: "mailbox-poll-failed",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: []
  });
  const recovered = parseDashboardSnapshot(available({
    recordedAt: "2026-12-24T18:01:00.000Z",
    occupiedSlots: 0,
    assignments: []
  }));
  assert.equal(populated?.assignments.length, 1);
  assert.equal(unavailable?.assignments.length, 0);
  assert.equal(unavailable?.availability, "unavailable");
  assert.equal(recovered?.availability, "available");
  assert.equal(recovered?.assignments.length, 0);
});
