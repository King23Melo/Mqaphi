import test from "node:test";
import assert from "node:assert/strict";
import { parseGitNameOnlyResult, gitPushRefspec, gitAddArguments, gitDiffArguments, validateGitPushRemote, classifyGitFailure } from "./git-output.js";

const nul = String.fromCharCode(0);
const newline = String.fromCharCode(10);

test("keeps stderr warnings separate from changed paths", () => {
  const stdout = "bridge-check.txt.txt" + nul;
  const stderr = "warning: in the working copy of 'bridge-check.txt.txt', LF will be replaced by CRLF the next time Git touches it" + newline;
  const result = parseGitNameOnlyResult({ stdout, stderr });
  assert.deepEqual(result.files, ["bridge-check.txt.txt"]);
  assert.equal(result.diagnostics, stderr);
  assert.equal(result.files.some(path => path.startsWith("warning:")), false);
});

test("preserves leading and embedded filename whitespace", () => {
  const stdout = [" leading-space.ts", "trailing-space .ts"].join(nul) + nul;
  const result = parseGitNameOnlyResult({ stdout, stderr: "" });
  assert.deepEqual(result.files, [" leading-space.ts", "trailing-space .ts"]);
});

test("preserves newline characters inside a filename with NUL-delimited output", () => {
  const newlinePath = "line" + newline + "break.txt";
  const stdout = [newlinePath, "safe.txt"].join(nul) + nul;
  const result = parseGitNameOnlyResult({ stdout, stderr: "" });
  assert.deepEqual(result.files, [newlinePath, "safe.txt"]);
});

test("omits empty output entries without trimming valid paths", () => {
  const stdout = ["src/a.ts", "", "README.md"].join(nul) + nul;
  const result = parseGitNameOnlyResult({ stdout, stderr: "" });
  assert.deepEqual(result.files, ["src/a.ts", "README.md"]);
  assert.equal(result.diagnostics, undefined);
});

test("binds Git push to the exact approved commit and destination branch", () => {
  const sha = "a".repeat(40);
  assert.equal(gitPushRefspec("feature/safe-change", sha), sha + ":refs/heads/feature/safe-change");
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

test("Git diff treats returned filenames literally rather than as pathspec patterns", () => {
  assert.deepEqual(gitDiffArguments(":(glob)**"), [
    "--literal-pathspecs", "diff", "--no-ext-diff", "--", ":(glob)**"
  ]);
});

test("Git push remotes must be network URLs without embedded credentials", () => {
  assert.doesNotThrow(() => validateGitPushRemote("https://github.com/owner/repo.git"));
  assert.doesNotThrow(() => validateGitPushRemote("ssh://git@github.com/owner/repo.git"));
  assert.doesNotThrow(() => validateGitPushRemote("git@github.com:owner/repo.git"));
  assert.throws(() => validateGitPushRemote("http://github.com/owner/repo.git"), /HTTPS\/SSH/);
  assert.throws(() => validateGitPushRemote("https://token@github.com/owner/repo.git"), /embedded credentials/);
  assert.throws(() => validateGitPushRemote("https://github.com/owner/repo.git?token=secret"), /query tokens/);
  assert.throws(() => validateGitPushRemote("ext::sh-c-command"), /HTTPS\/SSH/);
});


test("classifies explicit non-repository diagnostics consistently across Git exit codes", () => {
  assert.equal(classifyGitFailure({ message: "fatal: not a git repository (or any of the parent directories): .git", exitCode: 128 }), "not-a-repository");
  assert.equal(classifyGitFailure({ message: "fatal: not a git repository (or any of the parent directories): .git", exitCode: 128, hasGitMetadata: true }), "unavailable");
  assert.equal(classifyGitFailure({ message: "warning: Not a git repository. Use --no-index to compare two paths outside a working tree", exitCode: 129 }), "not-a-repository");
  assert.equal(classifyGitFailure({ message: "fatal: this operation must be run in a work tree", exitCode: 128 }), "not-a-repository");
});

test("classifies Windows generic exit-128 failures using Git metadata presence", () => {
  assert.equal(classifyGitFailure({ message: "Command failed: git status --short --branch", exitCode: 128, hasGitMetadata: false }), "not-a-repository");
  assert.equal(classifyGitFailure({ message: "Command failed: git status --short --branch", exitCode: 128, hasGitMetadata: true }), "unavailable");
  assert.equal(classifyGitFailure({ message: "Command failed: git status --short --branch", exitCode: 128, hasGitMetadata: false, gitEnvironmentOverride: true }), "unavailable");
});

test("does not misclassify genuine Git execution and repository failures", () => {
  assert.equal(classifyGitFailure({ message: "fatal: loose object is corrupt", exitCode: 128, hasGitMetadata: true }), "unavailable");
  assert.equal(classifyGitFailure({ message: "fatal: bad config value", exitCode: 128, hasGitMetadata: false }), "unavailable");
  assert.equal(classifyGitFailure({ message: "spawn git ENOENT", exitCode: "ENOENT", hasGitMetadata: false }), "unavailable");
  assert.equal(classifyGitFailure({ message: "fatal: bad config value", exitCode: 128, hasGitMetadata: false, gitEnvironmentOverride: true }), "unavailable");
});
