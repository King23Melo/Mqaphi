import * as vscode from "vscode";
import { spawn, type ChildProcess, execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import fs from "node:fs";

const execFileAsync = promisify(execFile);
const SECRET_KEY = "theBridge.controlPlaneApiKey";
const PROFILE = "bridge-local";
let tunnelProcess: ChildProcess | undefined;
let output: vscode.OutputChannel;
let tunnelHealthy = false;

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function redact(value: string): string {
  return value.replace(/(sk-[A-Za-z0-9_-]{12,})/g, "[REDACTED]")
    .replace(/(CONTROL_PLANE_API_KEY\s*[=:]\s*)[^\s]+/gi, "$1[REDACTED]");
}

function getConfig() {
  const config = vscode.workspace.getConfiguration("theBridge");
  return {
    installationPath: config.get<string>("installationPath", ""),
    tunnelClientPath: config.get<string>("tunnelClientPath", "tunnel-client"),
    tunnelId: config.get<string>("tunnelId", "")
  };
}

async function configureTunnel(context: vscode.ExtensionContext): Promise<void> {
  const current = getConfig();
  const tunnelId = await vscode.window.showInputBox({
    title: "The Bridge — Secure MCP Tunnel",
    prompt: "Enter the tunnel ID created in OpenAI Platform. This is an identifier, not the runtime key.",
    value: current.tunnelId,
    ignoreFocusOut: true
  });
  if (!tunnelId?.trim()) return;
  if (!/^tunnel_[A-Za-z0-9_-]{8,}$/.test(tunnelId.trim())) {
    vscode.window.showErrorMessage("The tunnel ID format is invalid.");
    return;
  }
  const key = await vscode.window.showInputBox({
    title: "The Bridge — Runtime credential",
    prompt: "Enter the CONTROL_PLANE_API_KEY locally. It will be stored in VS Code SecretStorage, not settings or source control.",
    password: true,
    ignoreFocusOut: true
  });
  if (!key?.trim()) return;
  const clientPath = await vscode.window.showInputBox({
    title: "The Bridge — tunnel-client executable",
    prompt: "Enter tunnel-client or the full path to tunnel-client.exe.",
    value: current.tunnelClientPath,
    ignoreFocusOut: true
  });
  if (!clientPath?.trim()) return;

  await vscode.workspace.getConfiguration("theBridge").update("tunnelId", tunnelId.trim(), vscode.ConfigurationTarget.Global);
  await vscode.workspace.getConfiguration("theBridge").update("tunnelClientPath", clientPath.trim(), vscode.ConfigurationTarget.Global);
  await context.secrets.store(SECRET_KEY, key.trim());
  vscode.window.showInformationMessage("Tunnel settings and runtime key saved locally. The key is stored in VS Code SecretStorage.");
}

async function startTunnel(context: vscode.ExtensionContext, withWrites = false): Promise<void> {
  if (tunnelProcess && tunnelProcess.exitCode === null) {
    vscode.window.showInformationMessage("The Bridge tunnel-client is already running.");
    return;
  }
  const workspace = workspaceRoot();
  const config = getConfig();
  if (!workspace) {
    vscode.window.showWarningMessage("Open the project workspace that ChatGPT should access.");
    return;
  }
  if (!config.installationPath || !fs.existsSync(path.join(config.installationPath, "package.json"))) {
    vscode.window.showErrorMessage("Set The Bridge installation path first.");
    return;
  }
  if (!config.tunnelId) {
    vscode.window.showWarningMessage("Configure the Secure MCP Tunnel ID and runtime key first.");
    return;
  }
  const apiKey = await context.secrets.get(SECRET_KEY);
  if (!apiKey) {
    vscode.window.showWarningMessage("Configure the Secure MCP Tunnel runtime key first.");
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

  const env = {
    ...process.env,
    CONTROL_PLANE_API_KEY: apiKey,
    BRIDGE_WORKSPACE_ROOT: workspace,
    BRIDGE_ALLOW_WRITES: withWrites ? "true" : "false"
  };
  const client = config.tunnelClientPath;
  output.appendLine(`Preparing Secure MCP Tunnel for workspace: ${workspace}`);
  try {
    await execFileAsync(client, [
      "init", "--sample", "sample_mcp_stdio_local", "--profile", PROFILE,
      "--tunnel-id", config.tunnelId,
      "--mcp-command", "npm run start --workspace=@the-bridge/server"
    ], { cwd: config.installationPath, env, windowsHide: true, timeout: 30_000 });
    const doctor = await execFileAsync(client, ["doctor", "--profile", PROFILE, "--explain"], {
      cwd: config.installationPath, env, windowsHide: true, timeout: 60_000, maxBuffer: 2 * 1024 * 1024
    });
    output.appendLine(redact(doctor.stdout));
    if (doctor.stderr) output.appendLine(redact(doctor.stderr));
  } catch (error) {
    const e = error as { message?: string; stdout?: string; stderr?: string };
    output.appendLine(redact(e.stdout ?? ""));
    output.appendLine(redact(e.stderr ?? ""));
    vscode.window.showErrorMessage("Secure MCP Tunnel setup/doctor failed. See The Bridge output channel.");
    return;
  }

  tunnelProcess = spawn(client, ["run", "--profile", PROFILE], {
    cwd: config.installationPath,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  tunnelProcess.stdout?.on("data", chunk => output.append(redact(chunk.toString())));
  tunnelProcess.stderr?.on("data", chunk => output.append(redact(chunk.toString())));
  tunnelProcess.on("error", error => output.appendLine(`tunnel-client process error: ${redact(error.message)}`));
  tunnelProcess.on("exit", (code, signal) => {
    output.appendLine(`tunnel-client exited (code=${code ?? "null"}, signal=${signal ?? "none"}).`);
    tunnelProcess = undefined;
    tunnelHealthy = false;
  });
  await new Promise(resolve => setTimeout(resolve, 1200));
  if (!tunnelProcess || tunnelProcess.exitCode !== null) {
    vscode.window.showErrorMessage("tunnel-client did not stay running. Check The Bridge output channel.");
    return;
  }
  tunnelHealthy = true;
  vscode.window.showInformationMessage(`The Bridge tunnel-client is running. Writes are ${withWrites ? "enabled for this session" : "disabled"}.`);
}

async function stopTunnel(): Promise<void> {
  if (!tunnelProcess) {
    vscode.window.showInformationMessage("The Bridge tunnel-client is not running.");
    return;
  }
  const child = tunnelProcess;
  tunnelProcess = undefined;
  tunnelHealthy = false;
  child.kill();
  output.appendLine("Tunnel stop requested.");
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("The Bridge");
  context.subscriptions.push(output);
  context.subscriptions.push(
    vscode.commands.registerCommand("theBridge.setInstallationPath", async () => {
      const folder = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: "Select The Bridge repository folder" });
      if (folder?.[0]) {
        await vscode.workspace.getConfiguration("theBridge").update("installationPath", folder[0].fsPath, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage("The Bridge installation path has been saved.");
      }
    }),
    vscode.commands.registerCommand("theBridge.configureTunnel", () => configureTunnel(context)),
    vscode.commands.registerCommand("theBridge.startTunnel", () => startTunnel(context, false)),
    vscode.commands.registerCommand("theBridge.startTunnelWithWrites", () => startTunnel(context, true)),
    vscode.commands.registerCommand("theBridge.stopTunnel", stopTunnel),
    vscode.commands.registerCommand("theBridge.showStatus", () => {
      output.show(true);
      vscode.window.showInformationMessage(`The Bridge tunnel-client: ${tunnelHealthy ? "running (process active)" : "stopped"}; workspace: ${workspaceRoot() ?? "not open"}`);
    })
  );
}

export function deactivate(): void {
  tunnelProcess?.kill();
  tunnelProcess = undefined;
  tunnelHealthy = false;
}
