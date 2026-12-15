const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");

async function run() {
  console.log("MQP-EXTENSION-HOST-TEST: started");
  const extension = vscode.extensions.getExtension("the-bridge-project.the-bridge-vscode");
  assert.ok(extension, "Mqaphi extension must be discoverable by its published extension ID");
  await extension.activate();

  const requiredCommands = [
    "theBridge.connectMailbox",
    "theBridge.startMailbox",
    "theBridge.stopMailbox",
    "theBridge.showStatus",
    "theBridge.showDashboard",
    "theBridge.refreshRecovery"
  ];
  const registered = new Set(await vscode.commands.getCommands(true));
  for (const command of requiredCommands) {
    assert.ok(registered.has(command), `Missing registered command: ${command}`);
  }
  assert.equal(vscode.workspace.workspaceFolders?.length, 1,
    "the extension-host smoke test must start with exactly one workspace folder");

  const warnings = [];
  const originalWarning = vscode.window.showWarningMessage;
  vscode.window.showWarningMessage = async (...args) => {
    warnings.push(String(args[0]));
    return undefined;
  };
  try {
    // The test profile has no stored GitHub token; startup must refuse to spawn
    // a mailbox process rather than treating missing credentials as permission.
    await vscode.commands.executeCommand("theBridge.startMailbox");
    assert.ok(warnings.some(message => /Connect the GitHub mailbox first/.test(message)),
      "single-workspace startup without a token must be rejected");
    await vscode.commands.executeCommand("theBridge.showStatus");
    await vscode.commands.executeCommand("theBridge.showDashboard");
    await vscode.commands.executeCommand("theBridge.refreshRecovery");
  } finally {
    vscode.window.showWarningMessage = originalWarning;
  }
  console.log("MQP-EXTENSION-HOST-TEST: passed");
}
module.exports = { run };
