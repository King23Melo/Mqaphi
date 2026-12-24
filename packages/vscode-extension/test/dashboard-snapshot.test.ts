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

test("accepts an unavailable snapshot only when all stale capacity and assignment data is suppressed", () => {
  const parsed = parseDashboardSnapshot({
    ...common,
    availability: "unavailable",
    unavailableReason: "mailbox-poll-failed",
    maxSlots: null,
    occupiedSlots: null,
    pendingApprovals: null,
    assignments: []
  });
  assert.equal(parsed?.availability, "unavailable");
  assert.deepEqual(parsed?.assignments, []);
});

test("rejects unavailable snapshots that retain stale assignment rows", () => {
  const parsed = parseDashboardSnapshot({
    ...common,
    availability: "unavailable",
    unavailableReason: "mailbox-poll-failed",
    maxSlots: null,
    occupiedSlots: null,
    pendingApprovals: null,
    assignments: [{ assignmentId: "stale-assignment" }]
  });
  assert.equal(parsed, undefined);
});

test("rejects unavailable snapshots that retain stale capacity counts", () => {
  const parsed = parseDashboardSnapshot({
    ...common,
    availability: "unavailable",
    unavailableReason: "mailbox-poll-failed",
    maxSlots: 3,
    occupiedSlots: 2,
    pendingApprovals: null,
    assignments: []
  });
  assert.equal(parsed, undefined);
});

test("accepts a structurally valid available snapshot", () => {
  const parsed = parseDashboardSnapshot({
    ...common,
    availability: "available",
    maxSlots: 3,
    occupiedSlots: 2,
    pendingApprovals: 1,
    assignments: []
  });
  assert.equal(parsed?.availability, "available");
  assert.equal(parsed?.occupiedSlots, 2);
});

test("rejects malformed available capacity and impossible occupancy", () => {
  for (const fields of [
    { maxSlots: 3, occupiedSlots: -1, pendingApprovals: 0 },
    { maxSlots: 3, occupiedSlots: 4, pendingApprovals: 0 },
    { maxSlots: 3, occupiedSlots: 1.5, pendingApprovals: 0 },
    { maxSlots: Number.MAX_SAFE_INTEGER + 1, occupiedSlots: 0, pendingApprovals: 0 }
  ]) {
    assert.equal(parseDashboardSnapshot({ ...common, ...fields, assignments: [] }), undefined);
  }
});

test("rejects unavailable snapshots without a reason or with non-null capacity", () => {
  assert.equal(parseDashboardSnapshot({
    ...common, availability: "unavailable", unavailableReason: "  ",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: []
  }), undefined);
});
