import test from "node:test";
import assert from "node:assert/strict";
import { parseGitNameOnlyOutput } from "./git-output.js";

test("parses changed paths from stdout without including stderr diagnostics", () => {
  const stdout = "bridge-check.txt.txt\r\n";
  const stderr = "warning: in the working copy of 'bridge-check.txt.txt', LF will be replaced by CRLF the next time Git touches it\n";
  assert.deepEqual(parseGitNameOnlyOutput(stdout), ["bridge-check.txt.txt"]);
  assert.equal(parseGitNameOnlyOutput(stdout).some(path => path.startsWith("warning:")), false);
  assert.match(stderr, /^warning:/);
});

test("returns only non-empty paths from name-only stdout", () => {
  assert.deepEqual(parseGitNameOnlyOutput("src/a.ts\n\nREADME.md\n"), ["src/a.ts", "README.md"]);
});
