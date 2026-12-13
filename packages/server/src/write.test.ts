import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { replaceWorkspaceFile } from "./write.js";

test("write requires an exact current content hash and creates a backup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-write-"));
  const audit = await mkdtemp(path.join(os.tmpdir(), "bridge-audit-"));
  const oldLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = audit;
  try {
    const file = path.join(root, "sample.txt");
    await writeFile(file, "before");
    const hash = createHash("sha256").update("before").digest("hex");
    const result = await replaceWorkspaceFile(root, "sample.txt", "after", hash);
    assert.equal(await readFile(file, "utf8"), "after");
    assert.equal(result.previousSha256, hash);
    assert.equal((await readFile(path.join(audit, "TheBridge", "backups", result.backupId + ".bak"), "utf8")), "before");
  } finally {
    if (oldLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = oldLocal;
    await rm(root, { recursive: true, force: true });
    await rm(audit, { recursive: true, force: true });
  }
});

test("write rejects stale hashes and protected secret paths", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-write-"));
  try {
    await writeFile(path.join(root, "sample.txt"), "current");
    await assert.rejects(replaceWorkspaceFile(root, "sample.txt", "new", "0".repeat(64)), /changed since it was read/);
    await assert.rejects(replaceWorkspaceFile(root, ".env", "secret", "0".repeat(64)), /protected/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
