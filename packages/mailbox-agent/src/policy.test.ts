import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, symlink, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertSafeRelativePath, readWorkspaceFile, replaceWorkspaceFile } from "./policy.js";
import { createHash } from "node:crypto";

test("workspace paths reject traversal and secret locations", () => {
  assert.throws(() => assertSafeRelativePath("../outside.txt"));
  assert.throws(() => assertSafeRelativePath(".env"));
  assert.throws(() => assertSafeRelativePath(".ssh/id_rsa"));
  assert.throws(() => assertSafeRelativePath("certs/server.pem"));
  assert.doesNotThrow(() => assertSafeRelativePath("src/index.ts"));
});

test("read returns exact SHA-256 and content", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-"));
  try {
    await writeFile(path.join(root, "sample.txt"), "sample");
    const result = await readWorkspaceFile(root, "sample.txt");
    assert.equal(result.content, "sample");
    assert.equal(result.sha256, createHash("sha256").update("sample").digest("hex"));
    assert.equal(result.path, "sample.txt");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("replace requires current hash, backs up old bytes, and blocks stale writes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-"));
  const audit = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-audit-"));
  const old = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = audit;
  try {
    const file = path.join(root, "sample.txt");
    await writeFile(file, "old");
    const hash = createHash("sha256").update("old").digest("hex");
    const result = await replaceWorkspaceFile(root, "sample.txt", "new", hash);
    assert.equal(result.previousSha256, hash);
    assert.equal(await (await import("node:fs/promises")).readFile(file, "utf8"), "new");
    await assert.rejects(replaceWorkspaceFile(root, "sample.txt", "stale", hash), /changed since it was read/);
  } finally {
    if (old === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = old;
    await rm(root, { recursive: true, force: true });
    await rm(audit, { recursive: true, force: true });
  }
});

test("symlinks cannot escape the workspace", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-outside-"));
  try {
    await writeFile(path.join(outside, "secret.txt"), "secret");
    await symlink(path.join(outside, "secret.txt"), path.join(root, "escape.txt"));
    await assert.rejects(readWorkspaceFile(root, "escape.txt"));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
