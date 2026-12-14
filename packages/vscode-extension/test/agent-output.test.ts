import test from "node:test";
import assert from "node:assert/strict";
import { splitCompleteLines } from "../src/agent-output.js";

test("splits CRLF and LF output into complete lines", () => {
  assert.deepEqual(splitCompleteLines('{"type":"one"}\r\n{"type":"two"}\n'), {
    lines: ['{"type":"one"}', '{"type":"two"}', ""],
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
