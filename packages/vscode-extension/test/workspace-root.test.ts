import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { resolveWorkspaceRoot } from "../src/workspace-root.js";

test("workspace root resolver rejects zero and multi-root workspaces", () => {
  assert.equal(resolveWorkspaceRoot([]), undefined);
  assert.equal(resolveWorkspaceRoot([
    { uri: { fsPath: path.join("tmp", "one") } },
    { uri: { fsPath: path.join("tmp", "two") } }
  ]), undefined);
});

test("workspace root resolver returns the canonical absolute path for exactly one folder", () => {
  const folder = path.join("tmp", "mqaphi-single-root");
  assert.equal(resolveWorkspaceRoot([{ uri: { fsPath: folder } }]), path.resolve(folder));
});
