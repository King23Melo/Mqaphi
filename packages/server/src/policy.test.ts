import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, symlink, rm, realpath, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertAllowedValidationScript, PolicyError, resolveWorkspacePath } from "./policy.js";

test("validation scripts are a strict allowlist", () => {
  assert.equal(assertAllowedValidationScript("validate"), "validate");
  assert.throws(() => assertAllowedValidationScript("install && whoami"), PolicyError);
});

test("workspace path resolver rejects absolute and traversal paths", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-policy-"));
  try {
    await writeFile(path.join(root, "safe.txt"), "safe");
    assert.equal(await resolveWorkspacePath(root, "safe.txt"), await realpath(path.join(root, "safe.txt")));
    await assert.rejects(resolveWorkspacePath(root, "../outside.txt"), PolicyError);
    await assert.rejects(resolveWorkspacePath(root, path.join(root, "safe.txt")), PolicyError);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("workspace path resolver denies common secret files and directories", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-policy-"));
  try {
    await writeFile(path.join(root, ".env"), "secret");
    await mkdir(path.join(root, ".ssh"));
    await writeFile(path.join(root, ".ssh", "id_rsa"), "private key");
    await writeFile(path.join(root, "credentials.json"), "{}");
    await assert.rejects(resolveWorkspacePath(root, ".env"), PolicyError);
    await assert.rejects(resolveWorkspacePath(root, ".ssh/id_rsa"), PolicyError);
    await assert.rejects(resolveWorkspacePath(root, "credentials.json"), PolicyError);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("workspace path resolver rejects symlinks that escape the root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-policy-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "bridge-outside-"));
  try {
    await writeFile(path.join(outside, "secret.txt"), "secret");
    await symlink(path.join(outside, "secret.txt"), path.join(root, "escape.txt"));
    await assert.rejects(resolveWorkspacePath(root, "escape.txt"), PolicyError);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
