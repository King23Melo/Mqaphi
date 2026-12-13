import test from "node:test";
import assert from "node:assert/strict";
import { parseTask, isAuthorizedActor } from "./protocol.js";

const envelope = (task: Record<string, unknown>) => "<!-- the-bridge-task:v1 -->\n" + JSON.stringify(task);

test("parses a valid structured task envelope", () => {
  const body = envelope({ schemaVersion: 1, taskId: "status-001", operation: "workspace.status", args: {} });
  assert.deepEqual(parseTask(body), { taskId: "status-001", operation: "workspace.status", args: {} });
});

test("accepts an explicit guided assignment with ordered atomic steps", () => {
  const args = {
    objective: "Inspect and validate the application",
    guidelines: ["Do not modify files.", "Stop if a step fails."],
    steps: [
      { id: "inspect", instruction: "Read the root manifest.", operation: "workspace.read", args: { path: "package.json" } },
      { id: "status", instruction: "Report repository status.", operation: "workspace.status", args: {} }
    ]
  };
  assert.equal(parseTask(envelope({ schemaVersion: 1, taskId: "assignment-001", operation: "assignment.execute", args })).operation, "assignment.execute");
});

test("rejects assignments without explicit steps or with nested assignments", () => {
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "assignment-002", operation: "assignment.execute",
    args: { objective: "Do work", guidelines: ["Stay in scope"], steps: [] }
  })), /1–20 explicit sequential steps/);
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "assignment-003", operation: "assignment.execute",
    args: { objective: "Do work", guidelines: ["Stay in scope"], steps: [
      { id: "nested", instruction: "Delegate again", operation: "assignment.execute", args: {} }
    ] }
  })), /nested assignments are prohibited/);
});

test("rejects unknown operations and unsafe task identifiers", () => {
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "t1", operation: "shell.exec", args: { command: "whoami" } })), /Invalid or unsupported/);
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "t1-->fake", operation: "workspace.status", args: {} })), /Invalid or unsupported/);
});

test("rejects malformed envelopes and oversized arguments", () => {
  assert.throws(() => parseTask("not a task"), /Missing task envelope/);
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "t2", operation: "workspace.write", args: { content: "x".repeat(51_000) }
  })), /50 KB limit/);
});

test("only the configured mailbox actor is accepted", () => {
  assert.equal(isAuthorizedActor("King23Melo", "King23Melo"), true);
  assert.equal(isAuthorizedActor("king23melo", "King23Melo"), true);
  assert.equal(isAuthorizedActor("another-user", "King23Melo"), false);
  assert.equal(isAuthorizedActor(undefined, "King23Melo"), false);
});


test("accepts valid dependency declarations and rejects malformed or self dependencies", () => {
  const base = { objective: "Build dependency-aware work", guidelines: ["Respect prerequisites"], steps: [
    { id: "inspect", instruction: "Inspect source.", operation: "workspace.status", args: {} }
  ] };
  assert.equal(parseTask(envelope({ schemaVersion: 1, taskId: "assignment-deps", operation: "assignment.execute", args: { ...base, assignmentId: "task-B", dependsOn: ["task-A"] } })).operation, "assignment.execute");
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "assignment-self", operation: "assignment.execute", args: { ...base, assignmentId: "task-A", dependsOn: ["task-A"] } })), /cannot depend on itself/);
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "assignment-bad-deps", operation: "assignment.execute", args: { ...base, dependsOn: ["bad id"] } })), /dependencies must be a unique list/);
});


test("accepts workspace.create with path and content", () => {
  const body = envelope({ schemaVersion: 1, taskId: "create-001", operation: "workspace.create", args: { path: "README.md", content: "# Bridge\\n" } });
  assert.deepEqual(parseTask(body), { taskId: "create-001", operation: "workspace.create", args: { path: "README.md", content: "# Bridge\\n" } });
});

test("accepts workspace.restore only with the explicit backup ID argument envelope", () => {
  const body = envelope({ schemaVersion: 1, taskId: "restore-001", operation: "workspace.restore", args: { backupId: "c9daff35-2746-43d3-a3cc-0e8a3e12df7f" } });
  assert.deepEqual(parseTask(body), { taskId: "restore-001", operation: "workspace.restore", args: { backupId: "c9daff35-2746-43d3-a3cc-0e8a3e12df7f" } });
});
