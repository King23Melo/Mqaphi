import test from "node:test";
import assert from "node:assert/strict";
import { isDashboardSnapshotMessage, splitCompleteLines } from "../src/agent-output.js";

test("splits CRLF and LF output into complete lines", () => {
  assert.deepEqual(splitCompleteLines('{"type":"one"}\r\n{"type":"two"}\n'), {
    lines: ['{"type":"one"}', '{"type":"two"}'],
    remainder: ""
  });
});

test("preserves a partial JSON event until the remaining chunk arrives", () => {
  const first = splitCompleteLines('{"type":"approval_');
  assert.deepEqual(first, { lines: [], remainder: '{"type":"approval_' });
  const second = splitCompleteLines(first.remainder + 'required"}\n');
  assert.deepEqual(second, {
    lines: ['{"type":"approval_required"}'],
    remainder: ""
  });
});

test("handles a CRLF boundary split across process data chunks", () => {
  const first = splitCompleteLines('event\r');
  assert.deepEqual(first, { lines: [], remainder: 'event\r' });
  const second = splitCompleteLines(first.remainder + '\nnext\n');
  assert.deepEqual(second, { lines: ["event", "next"], remainder: "" });
});


const dashboardBase = {
  type: "dashboard_snapshot",
  recordedAt: "2026-12-24T18:00:00.000Z",
  workspaceRoot: "C:/work/Mqaphi",
  gitBranch: "main",
  workspaceFilesChanged: [],
};

test("accepts an unavailable dashboard snapshot only when capacity is unknown and rows are suppressed", () => {
  assert.equal(isDashboardSnapshotMessage({
    ...dashboardBase, availability: "unavailable", unavailableReason: "durable-reconstruction-incomplete",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: []
  }), true);
  assert.equal(isDashboardSnapshotMessage({
    ...dashboardBase, availability: "unavailable", unavailableReason: "durable-reconstruction-incomplete",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null,
    assignments: [{ assignmentId: "stale-row" }]
  }), false);
  assert.equal(isDashboardSnapshotMessage({
    ...dashboardBase, availability: "unavailable", unavailableReason: "durable-reconstruction-incomplete",
    maxSlots: 3, occupiedSlots: 0, pendingApprovals: 0, assignments: []
  }), false);
});

test("accepts available dashboard snapshots and rejects malformed capacity fields", () => {
  assert.equal(isDashboardSnapshotMessage({
    ...dashboardBase, availability: "available", maxSlots: 3, occupiedSlots: 2,
    pendingApprovals: 1, assignments: [{ assignmentId: "active" }]
  }), true);
  assert.equal(isDashboardSnapshotMessage({
    ...dashboardBase, availability: "available", maxSlots: null, occupiedSlots: 0,
    pendingApprovals: 0, assignments: []
  }), false);
});
