const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");

async function run() {
  console.log("MQP-EXTENSION-HOST-TEST: started");
  try {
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
    "the test host must start with exactly one workspace folder");

  const warnings = [];
  const originalWarning = vscode.window.showWarningMessage;
  vscode.window.showWarningMessage = async (...args) => {
    warnings.push(String(args[0]));
    return undefined;
  };
  const secondWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "mqaphi-extension-multiroot-"));
  try {
    // No token is installed in this test profile. Starting with one workspace
    // must fail closed at the missing-token gate and never spawn a mailbox agent.
    await vscode.commands.executeCommand("theBridge.startMailbox");
    assert.ok(warnings.some(message => /Connect the GitHub mailbox first/.test(message)),
      "single-workspace startup without a token must be rejected");

    warnings.length = 0;
    assert.equal(vscode.workspace.updateWorkspaceFolders(1, 0, {
      uri: vscode.Uri.file(secondWorkspace),
      name: "Mqaphi second test workspace"
    }), true);
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(vscode.workspace.workspaceFolders?.length, 2);
    await vscode.commands.executeCommand("theBridge.startMailbox");
    assert.ok(warnings.some(message => /requires exactly one open workspace folder/.test(message)),
      "multi-root startup must fail closed before launching the mailbox agent");

    await vscode.commands.executeCommand("theBridge.showStatus");
    await vscode.commands.executeCommand("theBridge.showDashboard");
    await vscode.commands.executeCommand("theBridge.refreshRecovery");
  } finally {
    vscode.window.showWarningMessage = originalWarning;
    if ((vscode.workspace.workspaceFolders?.length ?? 0) > 1) {
      vscode.workspace.updateWorkspaceFolders(1, 1);
    }
    await fs.rm(secondWorkspace, { recursive: true, force: true });
  }
  console.log("MQP-EXTENSION-HOST-TEST: passed");
  } catch (error) {
    console.error("MQP-EXTENSION-HOST-TEST: failed", error);
    throw error;
  }
}

module.exports = { run };
