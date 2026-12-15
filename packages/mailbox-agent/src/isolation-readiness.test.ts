import test from "node:test";
import assert from "node:assert/strict";
import { assertIsolationExecutionUnavailable, getIsolationReadiness } from "./isolation-readiness.js";

test("isolated workspaces remain fail-closed until all local safety gates are qualified", () => {
  const status = getIsolationReadiness();
  assert.equal(status.enabled, false);
  assert.equal(status.qualified, false);
  assert.equal(status.executionAvailable, false);
  assert.equal(status.state, "qualification-required");
  assert.equal(status.gates.length, 6);
  assert.ok(status.blockers.length >= 6);
  assert.ok(status.gates.every(gate => gate.qualified === false));
});

test("attempted isolated execution fails without creating a worktree", () => {
  assert.throws(
    () => assertIsolationExecutionUnavailable(),
    /disabled pending local safety qualification/
  );
});
