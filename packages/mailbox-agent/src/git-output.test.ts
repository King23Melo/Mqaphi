import test from "node:test";
import assert from "node:assert/strict";
import { parseGitNameOnlyResult } from "./git-output.js";

test("keeps stderr warnings separate from changed paths", () => {
  const stdout = "bridge-check.txt.txt\r\n";
  const stderr = "warning: in the working copy of 'bridge-check.txt.txt', LF will be replaced by CRLF the next time Git touches it\n";
  const result = parseGitNameOnlyResult({ stdout, stderr });

  assert.deepEqual(result.files, ["bridge-check.txt.txt"]);
  assert.equal(result.diagnostics, stderr);
  assert.equal(result.files.some(path => path.startsWith("warning:")), false);
});

test("preserves leading and embedded filename whitespace", () => {
  const stdout = " leading-space.ts\ntrailing-space .ts\n";
  const result = parseGitNameOnlyResult({ stdout, stderr: "" });

  assert.deepEqual(result.files, [" leading-space.ts", "trailing-space .ts"]);
});

test("omits empty output lines without trimming valid paths", () => {
  const result = parseGitNameOnlyResult({ stdout: "src/a.ts\n\nREADME.md\n", stderr: "" });

  assert.deepEqual(result.files, ["src/a.ts", "README.md"]);
  assert.equal(result.diagnostics, undefined);
});
