const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");
const { MqaphiDashboardProvider } = require("../dist/dashboard.js");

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

  const vsixSmoke = process.env.MQP_VSIX_SMOKE === "1";
  if (!vsixSmoke) {
    const warnings = [];
    const originalWarning = vscode.window.showWarningMessage;
    vscode.window.showWarningMessage = async (...args) => {
      warnings.push(String(args[0]));
      return undefined;
    };
    try {
      // The source extension-host suite verifies that missing credentials
      // reject startup. The artifact smoke test focuses on loading the exact
      // packaged extension and byte-for-byte payload parity.
      await vscode.commands.executeCommand("theBridge.startMailbox");
      assert.ok(warnings.some(message => /Connect the GitHub mailbox first/.test(message)),
        "single-workspace startup without a token must be rejected");
    } finally {
      vscode.window.showWarningMessage = originalWarning;
    }
  }
  await vscode.commands.executeCommand("theBridge.showStatus");
  await vscode.commands.executeCommand("theBridge.showDashboard");
  await vscode.commands.executeCommand("theBridge.refreshRecovery");

  // Exercise the real TreeDataProvider projection, not only the payload parser.
  const dashboard = new MqaphiDashboardProvider();
  const assignment = {
    assignmentId: "assignment-provider-test", issueNumber: 917, state: "running",
    checkpoint: 1, totalSteps: 2, completedStepIds: ["inspect"], dependsOn: [],
    slotHeld: true, validationStepIds: []
  };
  const baseSnapshot = {
    type: "dashboard_snapshot", recordedAt: new Date().toISOString(),
    workspaceRoot: vscode.workspace.workspaceFolders[0].uri.fsPath,
    gitBranch: "qualification", workspaceFilesChanged: [],
    maxSlots: 3, occupiedSlots: 1, pendingApprovals: 0, assignments: [assignment]
  };
  try {
    dashboard.update(baseSnapshot);
    const populated = dashboard.getChildren().map(item => item.label);
    assert.ok(populated.some(label => label === "Assignments (1)"),
      "available snapshot must expose assignment group");
    assert.ok(populated.some(label => label === "Execution slots"),
      "available snapshot must expose capacity");

    dashboard.update({
      ...baseSnapshot, availability: "unavailable",
      unavailableReason: "durable-reconstruction-incomplete",
      maxSlots: null, occupiedSlots: null, pendingApprovals: null, assignments: []
    });
    const unavailable = dashboard.getChildren().map(item => item.label);
    assert.deepEqual(unavailable, ["Mqaphi status unavailable"],
      "unavailable snapshot must remove all stale workspace, capacity and assignment rows");

    dashboard.update({ ...baseSnapshot, recordedAt: new Date(Date.now() + 1000).toISOString() });
    const recovered = dashboard.getChildren().map(item => item.label);
    assert.ok(recovered.some(label => label === "Assignments (1)"),
      "recovered snapshot must restore assignment group");
    assert.ok(recovered.some(label => label === "Execution slots"),
      "recovered snapshot must restore capacity");
  } finally {
    dashboard.dispose();
  }

  console.log("MQP-EXTENSION-HOST-TEST: passed");
}
module.exports = { run };
