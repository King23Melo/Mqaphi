import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertWorkspaceIdentity, redactGitRemote, findSensitiveFilenameCandidates } from "./workspace-identity.js";

test("workspace identity accepts only the exact canonical expected root", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "mqaphi-workspace-identity-"));
  const expected = path.join(parent, "expected");
  const other = path.join(parent, "other");
  await mkdir(expected);
  await mkdir(other);
  try {
    assert.equal(await assertWorkspaceIdentity(expected, expected, expected), await realpath(expected));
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
    assert.equal(await assertWorkspaceIdentity(expected, alias, expected), await realpath(expected));
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("workspace identity rejects a file path even when all three bindings agree", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "mqaphi-workspace-file-root-"));
  const file = path.join(parent, "not-a-workspace.txt");
  await writeFile(file, "not a directory", { flag: "wx" });
  try {
    await assert.rejects(
      assertWorkspaceIdentity(file, file, file),
      /is not a directory/
    );
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("workspace identity rejects a missing expected root", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "mqaphi-workspace-missing-"));
  const expected = path.join(parent, "missing");
  try {
    await assert.rejects(
      assertWorkspaceIdentity(expected, expected, expected),
      /could not be verified/
    );
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("Git remote reporting redacts credentials and query material", () => {
  assert.equal(redactGitRemote("https://user:secret@example.test/owner/repo.git?token=hidden#fragment"), "https://example.test/owner/repo.git");
  assert.equal(redactGitRemote("git@example.test:owner/repo.git"), "git@example.test:owner/repo.git");
});

test("secret-file discovery is filename-only and does not classify ordinary source files", () => {
  assert.deepEqual(
    findSensitiveFilenameCandidates([".env", ".env.local", "certs/client.pem", "id_ed25519", "src/index.ts", "README.md"]),
    [".env", ".env.local", "certs/client.pem", "id_ed25519"]
  );
});

test("sensitive filename inventory handles nested paths and Windows separators", () => {
  assert.deepEqual(
    findSensitiveFilenameCandidates(["config\\.env.production", "keys\\service.pfx", "src\\main.ts", "public\\logo.svg"]),
    ["config\\.env.production", "keys\\service.pfx"]
  );
});

test("remote redaction preserves repository identity while removing embedded credentials", () => {
  assert.equal(
    redactGitRemote("https://oauth2:ghp_exampletoken@github.com/ketoecrafts/Arvelo-testing.git"),
    "https://github.com/ketoecrafts/Arvelo-testing.git"
  );
});
