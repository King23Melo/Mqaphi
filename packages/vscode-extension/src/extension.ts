import * as vscode from "vscode";
import { spawn, type ChildProcess, execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import fs from "node:fs";

const execFileAsync = promisify(execFile);
const TOKEN_KEY = "theBridge.githubMailboxToken";
let agentProcess: ChildProcess | undefined;
let output: vscode.OutputChannel;
let stdoutBuffer = "";

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function config() {
  const c = vscode.workspace.getConfiguration("theBridge");
  return {
    installationPath: c.get<string>("installationPath", ""),
    mailboxRepo: c.get<string>("mailboxRepo", "King23Melo/chatgpt-vscode-bridge"),
    mailboxActor: c.get<string>("mailboxActor", "King23Melo"),
    pollInterval: c.get<number>("pollIntervalSeconds", 60),
    allowedGitRemote: c.get<string>("allowedGitRemote", "")
  };
}

async function validateToken(token: string, repo: string): Promise<string> {
  const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  const userResponse = await fetch("https://api.github.com/user", { headers, signal: AbortSignal.timeout(15000) });
  if (!userResponse.ok) throw new Error("GitHub authentication failed. Check the token or VS Code sign-in.");
  const user = await userResponse.json() as { login?: string };
  const repoResponse = await fetch("https://api.github.com/repos/" + repo, { headers, signal: AbortSignal.timeout(15000) });
  if (!repoResponse.ok) throw new Error("The connected GitHub account cannot access the private Bridge mailbox repository.");
  const issuesResponse = await fetch("https://api.github.com/repos/" + repo + "/issues?state=open&per_page=1", { headers, signal: AbortSignal.timeout(15000) });
  if (!issuesResponse.ok) throw new Error("The GitHub token cannot read mailbox issues. Grant Issues read/write access to this repository.");
  return user.login ?? "unknown";
}

async function connectMailbox(context: vscode.ExtensionContext): Promise<void> {
  const settings = config();
  if (!settings.mailboxRepo.includes("/")) {
    vscode.window.showErrorMessage("Mailbox repository must use owner/repository format.");
    return;
  }
  let token: string | undefined;
  let source = "VS Code GitHub sign-in";
  try {
    const session = await vscode.authentication.getSession("github", ["repo"], { createIfNone: true });
    token = session.accessToken;
  } catch {
    source = "fine-grained personal access token";
  }
  if (!token) {
    token = await vscode.window.showInputBox({
      title: "The Bridge — GitHub mailbox access",
      prompt: "Enter a fine-grained GitHub token stored only in VS Code SecretStorage. Grant this private repository Issues: Read and write.",
      password: true,
      ignoreFocusOut: true
    });
  }
  if (!token?.trim()) return;
  try {
    const login = await validateToken(token.trim(), settings.mailboxRepo);
    await context.secrets.store(TOKEN_KEY, token.trim());
    vscode.window.showInformationMessage(`GitHub mailbox connected as ${login} using ${source}.`);
  } catch (error) {
    vscode.window.showErrorMessage(error instanceof Error ? error.message : "GitHub mailbox validation failed.");
  }
}

function handleAgentMessage(line: string): void {
  try {
    const message = JSON.parse(line) as { type?: string; approvalId?: string; issueNumber?: number; taskId?: string; action?: string; details?: string };
    if (message.type !== "approval_required" || !message.approvalId || !agentProcess?.stdin) return;
    const child = agentProcess;
    void vscode.window.showWarningMessage(
      `The Bridge task requests approval: ${message.action ?? "change"}\nIssue #${message.issueNumber ?? "?"} · Task ${message.taskId ?? "?"}\n${(message.details ?? "").slice(0, 350)}`,
      { modal: true },
      "Approve",
      "Reject"
    ).then(choice => {
      child.stdin?.write(JSON.stringify({ type: "approval_response", approvalId: message.approvalId, approved: choice === "Approve" }) + "\n");
    });
  } catch {
    output.appendLine("Ignored malformed local agent event.");
  }
}

async function startMailbox(context: vscode.ExtensionContext): Promise<void> {
  if (agentProcess && agentProcess.exitCode === null) {
    vscode.window.showInformationMessage("The Bridge mailbox agent is already running.");
    return;
  }
  const workspace = workspaceRoot();
  const settings = config();
  const token = await context.secrets.get(TOKEN_KEY);
  if (!workspace) {
    vscode.window.showWarningMessage("Open the project folder that ChatGPT should work in.");
    return;
  }
  if (!settings.installationPath || !fs.existsSync(path.join(settings.installationPath, "package.json"))) {
    vscode.window.showErrorMessage("Run The Bridge: Set Installation Path and select the Bridge repository.");
    return;
  }
  if (!token) {
    vscode.window.showWarningMessage("Connect the GitHub mailbox first.");
    return;
  }
  const buildEnv = { ...process.env };
  delete buildEnv.GITHUB_TOKEN;
  try {
    await execFileAsync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build", "--workspace=@the-bridge/mailbox-agent"], {
      cwd: settings.installationPath, env: buildEnv, windowsHide: true, timeout: 60_000
    });
  } catch (error) {
    const e = error as { message?: string; stdout?: string; stderr?: string };
    output.appendLine(e.stdout ?? "");
    output.appendLine(e.stderr ?? "");
    vscode.window.showErrorMessage("Mailbox agent build failed. See The Bridge output channel.");
    return;
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_TOKEN: token,
    BRIDGE_WORKSPACE_ROOT: workspace,
    BRIDGE_MAILBOX_REPO: settings.mailboxRepo,
    BRIDGE_MAILBOX_ACTOR: settings.mailboxActor,
    BRIDGE_POLL_INTERVAL_MS: String(Math.max(30, settings.pollInterval) * 1000),
    BRIDGE_ALLOWED_GIT_REMOTE: settings.allowedGitRemote
  };
  output.appendLine(`Starting mailbox agent for ${settings.mailboxRepo}; workspace=${workspace}; poll=${settings.pollInterval}s.`);
  agentProcess = spawn(process.execPath, [path.join(settings.installationPath, "packages", "mailbox-agent", "dist", "agent.js")], {
    cwd: settings.installationPath,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  agentProcess.stdout?.on("data", chunk => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) handleAgentMessage(line);
  });
  agentProcess.stderr?.on("data", chunk => output.appendLine(chunk.toString().trimEnd()));
  agentProcess.on("error", error => output.appendLine(`Mailbox agent process error: ${error.message}`));
  agentProcess.on("exit", (code, signal) => {
    output.appendLine(`Mailbox agent exited (code=${code ?? "null"}, signal=${signal ?? "none"}).`);
    agentProcess = undefined;
    stdoutBuffer = "";
  });
  await new Promise(resolve => setTimeout(resolve, 1000));
  if (!agentProcess || agentProcess.exitCode !== null) {
    vscode.window.showErrorMessage("Mailbox agent did not stay running. Check The Bridge output channel.");
    return;
  }
  vscode.window.showInformationMessage("The Bridge mailbox agent is running. ChatGPT tasks will be picked up from the private GitHub repository.");
}

async function stopMailbox(): Promise<void> {
  if (!agentProcess) {
    vscode.window.showInformationMessage("The Bridge mailbox agent is not running.");
    return;
  }
  const child = agentProcess;
  agentProcess = undefined;
  child.kill();
  output.appendLine("Mailbox agent stop requested.");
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
    vscode.commands.registerCommand("theBridge.connectMailbox", () => connectMailbox(context)),
    vscode.commands.registerCommand("theBridge.startMailbox", () => startMailbox(context)),
    vscode.commands.registerCommand("theBridge.stopMailbox", stopMailbox),
    vscode.commands.registerCommand("theBridge.showStatus", () => {
      output.show(true);
      vscode.window.showInformationMessage(`The Bridge mailbox agent: ${agentProcess ? "running" : "stopped"}; workspace: ${workspaceRoot() ?? "not open"}`);
    })
  );
}

export function deactivate(): void {
  agentProcess?.kill();
  agentProcess = undefined;
}
