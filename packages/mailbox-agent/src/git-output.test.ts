import test from "node:test";
import assert from "node:assert/strict";
import { parseGitNameOnlyResult, gitPushRefspec, gitAddArguments, gitDiffArguments, validateGitPushRemote } from "./git-output.js";

test("keeps stderr warnings separate from changed paths", () => {
  const stdout = "bridge-check.txt.txt\\0";
  const stderr = "warning: in the working copy of 'bridge-check.txt.txt', LF will be replaced by CRLF the next time Git touches it\n";
  const result = parseGitNameOnlyResult({ stdout, stderr });

  assert.deepEqual(result.files, ["bridge-check.txt.txt"]);
  assert.equal(result.diagnostics, stderr);
  assert.equal(result.files.some(path => path.startsWith("warning:")), false);
});

test("preserves leading and embedded filename whitespace", () => {
  const stdout = " leading-space.ts\\0trailing-space .ts\\0";
  const result = parseGitNameOnlyResult({ stdout, stderr: "" });

  assert.deepEqual(result.files, [" leading-space.ts", "trailing-space .ts"]);
});

test("preserves newline characters inside a filename with NUL-delimited output", () => {
  const result = parseGitNameOnlyResult({ stdout: "line\\nbreak.txt\\0safe.txt\\0", stderr: "" });
  assert.deepEqual(result.files, ["line\\nbreak.txt", "safe.txt"]);
});

test("omits empty output lines without trimming valid paths", () => {
  const result = parseGitNameOnlyResult({ stdout: "src/a.ts\\0README.md\\0", stderr: "" });

  assert.deepEqual(result.files, ["src/a.ts", "README.md"]);
  assert.equal(result.diagnostics, undefined);
});

test("binds Git push to the exact approved commit and destination branch", () => {
  const sha = "a".repeat(40);
  assert.equal(gitPushRefspec("feature/safe-change", sha), `${sha}:refs/heads/feature/safe-change`);
  assert.throws(() => gitPushRefspec("main", sha), /invalid Git push branch/i);
  assert.throws(() => gitPushRefspec("feature/../main", sha), /invalid Git push branch/i);
  assert.throws(() => gitPushRefspec("feature/name:other", sha), /invalid Git push branch/i);
  assert.throws(() => gitPushRefspec("feature/safe-change", "not-a-sha"), /invalid Git push commit SHA/i);
});

test("Git staging treats approved paths literally rather than as pathspec patterns", () => {
  assert.deepEqual(gitAddArguments(["src/index.ts", ":(glob)**"]), [
    "--literal-pathspecs", "add", "--", "src/index.ts", ":(glob)**"
  ]);
});

test("Git push remotes must be network URLs without embedded credentials", () => {
  assert.doesNotThrow(() => validateGitPushRemote("https://github.com/owner/repo.git"));
  assert.doesNotThrow(() => validateGitPushRemote("ssh://git@github.com/owner/repo.git"));
  assert.doesNotThrow(() => validateGitPushRemote("git@github.com:owner/repo.git"));
  assert.throws(() => validateGitPushRemote("http://github.com/owner/repo.git"), /HTTPS\/SSH/);
  assert.throws(() => validateGitPushRemote("https://token@github.com/owner/repo.git"), /embedded credentials/);
  assert.throws(() => validateGitPushRemote("https://github.com/owner/repo.git?token=secret"), /query tokens/);
  assert.throws(() => validateGitPushRemote("ext::sh -c command"), /HTTPS\/SSH/);
});

test("Git diff treats returned filenames literally rather than as pathspec patterns", () => {
  assert.deepEqual(gitDiffArguments(":(glob)**"), [
    "--literal-pathspecs", "diff", "--no-ext-diff", "--", ":(glob)**"
  ]);
});
