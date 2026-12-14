import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertWorkspaceIdentity } from "./workspace-identity.js";

test("workspace identity accepts only the exact canonical expected root", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "mqaphi-workspace-identity-"));
  const expected = path.join(parent, "expected");
  const other = path.join(parent, "other");
  await mkdir(expected);
  await mkdir(other);
  try {
    assert.equal(await assertWorkspaceIdentity(expected, expected, expected), await import("node:fs/promises").then(fs => fs.realpath(expected)));
    await assert.rejects(assertWorkspaceIdentity(expected, other, other), /process is bound to/);
    await assert.rejects(assertWorkspaceIdentity(expected, expected, other), /VS Code currently selects/);
    await assert.rejects(assertWorkspaceIdentity(expected, expected, undefined), /identity unavailable/);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("workspace identity resolves symlink aliases before comparing roots", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "mqaphi-workspace-alias-"));
  const expected = path.join(parent, "project");
  const alias = path.join(parent, "alias");
  await mkdir(expected);
  try {
    await symlink(expected, alias, process.platform === "win32" ? "junction" : "dir");
    assert.equal(await assertWorkspaceIdentity(expected, alias, expected), await import("node:fs/promises").then(fs => fs.realpath(expected)));
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
