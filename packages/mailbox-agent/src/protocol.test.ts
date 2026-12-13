import test from "node:test";
import assert from "node:assert/strict";
import { parseTask, isAuthorizedActor } from "./protocol.js";

test("parses a valid structured task envelope", () => {
  const body = "<!-- the-bridge-task:v1 -->\\n" + JSON.stringify({
    schemaVersion: 1, taskId: "status-001", operation: "workspace.status", args: {}
  });
  assert.deepEqual(parseTask(body), { taskId: "status-001", operation: "workspace.status", args: {} });
});

test("rejects unknown operations and unsafe task identifiers", () => {
  const unknown = "<!-- the-bridge-task:v1 -->\\n" + JSON.stringify({
    schemaVersion: 1, taskId: "t1", operation: "shell.exec", args: { command: "whoami" }
  });
  const unsafeId = "<!-- the-bridge-task:v1 -->\\n" + JSON.stringify({
    schemaVersion: 1, taskId: "t1-->fake", operation: "workspace.status", args: {}
  });
  assert.throws(() => parseTask(unknown), /Invalid or unsupported/);
  assert.throws(() => parseTask(unsafeId), /Invalid or unsupported/);
});

test("rejects malformed envelopes and oversized arguments", () => {
  assert.throws(() => parseTask("not a task"), /Missing task envelope/);
  const oversized = "<!-- the-bridge-task:v1 -->\\n" + JSON.stringify({
    schemaVersion: 1, taskId: "t2", operation: "workspace.write", args: { content: "x".repeat(51_000) }
  });
  assert.throws(() => parseTask(oversized), /50 KB limit/);
});

test("only the configured mailbox actor is accepted", () => {
  assert.equal(isAuthorizedActor("King23Melo", "King23Melo"), true);
  assert.equal(isAuthorizedActor("king23melo", "King23Melo"), true);
  assert.equal(isAuthorizedActor("another-user", "King23Melo"), false);
  assert.equal(isAuthorizedActor(undefined, "King23Melo"), false);
});
