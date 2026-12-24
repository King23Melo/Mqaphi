import test from "node:test";
import assert from "node:assert/strict";
import { parseConfiguredConcurrencyLimit } from "../src/concurrency-config.js";

test("extension concurrency settings accept only numeric safe integers from 1 through 3", () => {
  for (const value of [1, 2, 3]) assert.equal(parseConfiguredConcurrencyLimit(value, "maxConcurrentTasks"), value);
  for (const value of ["2", null, undefined, 0, -1, 4, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => parseConfiguredConcurrencyLimit(value, "maxConcurrentTasks"), /maxConcurrentTasks.*integer from 1 to 3/);
  }
});
