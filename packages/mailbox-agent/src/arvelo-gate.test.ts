import assert from "node:assert/strict";
import test from "node:test";
import { arveloGateRejection, normalizeGitRemote } from "./arvelo-gate.js";

test("normalizes HTTPS and SSH GitHub origin forms", () => {
  assert.equal(normalizeGitRemote("git@github.com:ketoecrafts/Arvelo-testing.git"), "https://github.com/ketoecrafts/arvelo-testing");
  assert.equal(normalizeGitRemote("https://github.com/ketoecrafts/Arvelo-testing.git"), "https://github.com/ketoecrafts/arvelo-testing");
  assert.equal(normalizeGitRemote("ssh://git@github.com/ketoecrafts/Arvelo-testing.git"), "https://github.com/ketoecrafts/arvelo-testing");
  assert.equal(normalizeGitRemote("https://token@github.com/ketoecrafts/Arvelo-testing.git"), "https://github.com/ketoecrafts/arvelo-testing");
});

test("blocks the production Arvelo repository regardless of A0 acceptance", () => {
  const reason = arveloGateRejection({
    origin: "git@github.com:melusin90-pixel/Arvelo.git",
    accepted: true,
    acceptedWorkspaceRoot: "C:/Arvelo",
    actualWorkspaceRoot: "C:/Arvelo",
    platform: "win32"
  });
  assert.match(reason ?? "", /production repository.*prohibited/i);
});

test("blocks the testing repository until explicit A0 acceptance", () => {
  const reason = arveloGateRejection({
    origin: "https://github.com/ketoecrafts/Arvelo-testing.git",
    accepted: false,
    actualWorkspaceRoot: "C:/Arvelo",
    platform: "win32"
  });
  assert.match(reason ?? "", /M0 verification and explicit A0 acceptance/i);
});

test("blocks an origin changed after M0 even when it now points elsewhere", () => {
  const reason = arveloGateRejection({
    origin: "https://github.com/other-owner/other-repository.git",
    required: true,
    accepted: true,
    acceptedWorkspaceRoot: "C:/Arvelo-testing",
    actualWorkspaceRoot: "C:/Arvelo-testing",
    platform: "win32"
  });
  assert.match(reason ?? "", /origin changed after M0/i);
});

test("blocks accepted evidence bound to a different workspace root", () => {
  const reason = arveloGateRejection({
    origin: "https://github.com/ketoecrafts/Arvelo-testing",
    accepted: true,
    acceptedWorkspaceRoot: "C:/Arvelo-testing",
    actualWorkspaceRoot: "C:/Arvelo",
    platform: "win32"
  });
  assert.match(reason ?? "", /workspace root no longer matches/i);
});

test("allows the exact accepted testing workspace and unrelated repositories", () => {
  assert.equal(arveloGateRejection({
    origin: "https://github.com/ketoecrafts/Arvelo-testing.git",
    accepted: true,
    acceptedWorkspaceRoot: "C:/Arvelo",
    actualWorkspaceRoot: "c:/arvelo",
    platform: "win32"
  }), undefined);
  assert.equal(arveloGateRejection({
    origin: "https://github.com/King23Melo/chatgpt-vscode-bridge.git",
    accepted: false,
    actualWorkspaceRoot: "C:/Mqaphi"
  }), undefined);
});
