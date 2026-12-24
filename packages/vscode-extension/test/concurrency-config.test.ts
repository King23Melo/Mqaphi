import test from "node:test";
import assert from "node:assert/strict";
import { parseConfiguredConcurrencyLimit } from "../src/concurrency-config.js";

test("extension defaults an absent concurrency setting to one and accepts integer limits one through three", () => {
  assert.equal(parseConfiguredConcurrencyLimit(undefined, "maxConcurrentTasks"), 1);
  assert.equal(parseConfiguredConcurrencyLimit("", "maxConcurrentTasks"), 1);
  assert.equal(parseConfiguredConcurrencyLimit("   ", "maxConcurrentTasks"), 1);
  for (const value of [1, 2, 3]) assert.equal(parseConfiguredConcurrencyLimit(value, "maxConcurrentTasks"), value);
});

test("extension rejects malformed and unsafe concurrency settings before spawning the agent", () => {
  for (const value of [0, -1, 4, 2.5, NaN, Infinity, -Infinity, "2", "", "   ", null]) {
    assert.throws(() => parseConfiguredConcurrencyLimit(value, "maxConcurrentAssignments"), /integer from 1 to 3/);
  }
});
