import test from "node:test";
import assert from "node:assert/strict";
import { parseConfiguredConcurrencyLimit } from "../src/concurrency-config.js";

test("extension accepts only integer concurrency settings from one through three", () => {
  for (const value of [1, 2, 3]) assert.equal(parseConfiguredConcurrencyLimit(value, "maxConcurrentTasks"), value);
});

test("extension rejects malformed and unsafe concurrency settings before spawning the agent", () => {
  for (const value of [0, -1, 4, 2.5, NaN, Infinity, -Infinity, "2", null, undefined]) {
    assert.throws(() => parseConfiguredConcurrencyLimit(value, "maxConcurrentAssignments"), /integer from 1 to 3/);
  }
});
