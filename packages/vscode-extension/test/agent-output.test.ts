import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { dashboardUnavailableRow, isDashboardSnapshotMessage, splitCompleteLines } from "../src/agent-output.js";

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
  assert.equal(isDashboardSnapshotMessage({
    ...dashboardBase, availability: "unavailable", unavailableReason: "",
    maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: []
  }), false);
  assert.equal(isDashboardSnapshotMessage({
    ...dashboardBase, type: "other_event", availability: "available",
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


test("dashboard projection exposes one unavailable status row and no capacity or assignment rows", () => {
  const unavailable = dashboardUnavailableRow({
    availability: "unavailable",
    unavailableReason: "mailbox-poll-failed",
    recordedAt: "2026-12-24T18:00:00.000Z"
  });
  assert.deepEqual(unavailable, {
    label: "Mqaphi status unavailable",
    description: "mailbox-poll-failed",
    tooltip: "Snapshot recorded at 2026-12-24T18:00:00.000Z; capacity and assignment details are intentionally suppressed."
  });
  assert.equal(dashboardUnavailableRow({
    availability: "available", recordedAt: "2026-12-24T18:01:00.000Z"
  }), undefined);
});


test("canonical mailbox repository defaults stay aligned across agent, extension and manifest", () => {
  const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const agentSource = readFileSync(resolve(repositoryRoot, "packages/mailbox-agent/src/agent.ts"), "utf8");
  const extensionSource = readFileSync(resolve(repositoryRoot, "packages/vscode-extension/src/extension.ts"), "utf8");
  const manifest = JSON.parse(readFileSync(resolve(repositoryRoot, "packages/vscode-extension/package.json"), "utf8")) as {
    contributes: { configuration: { properties: Record<string, { default?: unknown }> } }
  };

  const agentDefault = agentSource.match(/BRIDGE_MAILBOX_REPO\\s*\\|\\|\\s*"([^"]+)"/)?.[1];
  const extensionDefault = extensionSource.match(/mailboxRepo:\\s*c\\.get<string>\\("mailboxRepo",\\s*"([^"]+)"\\)/)?.[1];
  const manifestDefault = manifest.contributes.configuration.properties["theBridge.mailboxRepo"]?.default;

  assert.equal(agentDefault, "King23Melo/Mqaphi");
  assert.equal(extensionDefault, agentDefault);
  assert.equal(manifestDefault, agentDefault);
});
