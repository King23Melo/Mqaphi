import test from "node:test";
import assert from "node:assert/strict";
import { classifyAssignmentFailure } from "./failure-classification.js";

test("workspace identity failures are critical and never automatically retryable", () => {
  const result = classifyAssignmentFailure("Workspace identity mismatch: expected root differs");
  assert.equal(result?.category, "workspace-identity");
  assert.equal(result?.severity, "critical");
  assert.equal(result?.retryable, false);
});

test("network failures are retryable only after checkpoint verification", () => {
  const result = classifyAssignmentFailure("GitHub API 503: network timeout");
  assert.equal(result?.category, "network");
  assert.equal(result?.retryable, true);
  assert.match(result!.recommendedAction, /checkpoint/i);
});

test("unknown failures fail closed and produce a review instruction", () => {
  const result = classifyAssignmentFailure("unexpected issue");
  assert.equal(result?.category, "unknown");
  assert.equal(result?.retryable, false);
  assert.match(result!.recommendedAction, /do not automatically retry/i);
});

test("empty failure has no diagnosis", () => {
  assert.equal(classifyAssignmentFailure(undefined), undefined);
  assert.equal(classifyAssignmentFailure("  "), undefined);
});
