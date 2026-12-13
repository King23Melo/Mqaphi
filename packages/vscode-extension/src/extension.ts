import * as vscode from "vscode";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import fs from "node:fs";

let serverProcess: ChildProcess | undefined;
let output: vscode.OutputChannel;

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function npmCommand(): string {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

async function startServer(withWrites = false): Promise<void> {
  if (serverProcess && serverProcess.exitCode === null) {
    vscode.window.showInformationMessage("The Bridge server is already running.");
    return;
  }
  const root = workspaceRoot();
  if (!root) {
    vscode.window.showWarningMessage("Open a project folder before starting The Bridge.");
    return;
  }
  if (withWrites) {
    const choice = await vscode.window.showWarningMessage(
      "Enable file replacement tools for this workspace? ChatGPT must also ask for approval on every write. Protected files remain blocked.",
      { modal: true },
      "Enable for this session"
    );
    if (choice !== "Enable for this session") return;
  }
  const bridgeRoot = vscode.workspace.getConfiguration("theBridge").get<string>("installationPath");
  if (!bridgeRoot || !fs.existsSync(path.join(bridgeRoot, "package.json"))) {
    vscode.window.showErrorMessage("Set The Bridge installation path in Settings (theBridge.installationPath).");
    return;
  }
  output.appendLine(`Starting MCP server for workspace: ${root}; writes: ${withWrites ? "enabled" : "disabled"}`);
  serverProcess = spawn(npmCommand(), ["run", "start", "--workspace=@the-bridge/server"], {
    cwd: bridgeRoot,
    env: { ...process.env, BRIDGE_WORKSPACE_ROOT: root, BRIDGE_ALLOW_WRITES: withWrites ? "true" : "false" },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  serverProcess.stdout?.on("data", chunk => output.append(chunk.toString()));
  serverProcess.stderr?.on("data", chunk => output.append(chunk.toString()));
  serverProcess.on("error", error => output.appendLine(`Server process error: ${error.message}`));
  serverProcess.on("exit", (code, signal) => {
    output.appendLine(`Server exited (code=${code ?? "null"}, signal=${signal ?? "none"}).`);
    serverProcess = undefined;
  });
  await new Promise(resolve => setTimeout(resolve, 500));
  if (!serverProcess || serverProcess.exitCode !== null) {
    vscode.window.showErrorMessage("The Bridge server did not stay running. Check the The Bridge output channel.");
    return;
  }
  vscode.window.showInformationMessage(`The Bridge MCP server is running. File writes are ${withWrites ? "enabled for this session" : "disabled"}; start tunnel-client separately to connect ChatGPT.`);
}

async function stopServer(): Promise<void> {
  if (!serverProcess) {
    vscode.window.showInformationMessage("The Bridge server is not running.");
    return;
  }
  const child = serverProcess;
  serverProcess = undefined;
  child.kill();
  output.appendLine("Stop requested.");
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("The Bridge");
  context.subscriptions.push(output);
  context.subscriptions.push(
    vscode.commands.registerCommand("theBridge.startServer", () => startServer(false)),
    vscode.commands.registerCommand("theBridge.startServerWithWrites", () => startServer(true)),
    vscode.commands.registerCommand("theBridge.stopServer", stopServer),
    vscode.commands.registerCommand("theBridge.showStatus", () => {
      const root = workspaceRoot();
      output.show(true);
      vscode.window.showInformationMessage(`The Bridge: ${serverProcess ? "server process active" : "server stopped"}; workspace: ${root ?? "not open"}`);
    }),
    vscode.commands.registerCommand("theBridge.setInstallationPath", async () => {
      const folder = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: "Select The Bridge repository folder" });
      if (folder?.[0]) {
        await vscode.workspace.getConfiguration("theBridge").update("installationPath", folder[0].fsPath, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage("The Bridge installation path has been saved.");
      }
    })
  );
}

export function deactivate(): void {
  serverProcess?.kill();
  serverProcess = undefined;
}
