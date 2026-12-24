import * as vscode from "vscode";
import { spawn, type ChildProcess, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { resolveWorkspaceRoot } from "./workspace-root.js";
import { splitCompleteLines } from "./agent-output.js";
import { parseConfiguredConcurrencyLimit } from "./concurrency-config.js";
import fs from "node:fs";
import { MqaphiRecoveryProvider, type RecoverySnapshot } from "./recovery.js";
import { MqaphiDashboardProvider, type DashboardSnapshot } from "./dashboard.js";

const execFileAsync = promisify(execFile);
const TOKEN_KEY = "theBridge.githubMailboxToken";
let agentProcess: ChildProcess | undefined;
let agentWorkspaceRoot: string | undefined;
let startPromise: Promise<void> | undefined;
let workspaceTransitionPromise: Promise<void> | undefined;
let output: vscode.OutputChannel;
let stdoutBuffer = "";
let recoveryProvider: MqaphiRecoveryProvider | undefined;
let pendingRecoveryRequestId: string | undefined;
let dashboardProvider: MqaphiDashboardProvider | undefined;

function workspaceRoot(): string | undefined {
  // Assignment identity is ambiguous in a multi-root workspace. Fail closed
  // rather than silently binding the agent to whichever folder happens to be first.
  return resolveWorkspaceRoot(vscode.workspace.workspaceFolders ?? []);
}

function config() {
  const c = vscode.workspace.getConfiguration("theBridge");
  return {
    mailboxRepo: c.get<string>("mailboxRepo", "King23Melo/chatgpt-vscode-bridge"),
    mailboxActor: c.get<string>("mailboxActor", "King23Melo"),
    pollInterval: c.get<number>("pollIntervalSeconds", 30),
    allowedGitRemote: c.get<string>("allowedGitRemote", ""),
    maxConcurrentTasks: c.get<number>("maxConcurrentTasks", 1),
    maxConcurrentAssignments: c.get<number>("maxConcurrentAssignments", 1),
    maxTextFileSizeMb: c.get<number>("maxTextFileSizeMb", 5)
  };
}

async function validateToken(token: string, repo: string): Promise<string> {
  const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  const userResponse = await fetch("https://api.github.com/user", { headers, signal: AbortSignal.timeout(15000) });
  if (!userResponse.ok) throw new Error("GitHub authentication failed. Check the token or VS Code sign-in.");
  const user = await userResponse.json() as { login?: string };
  const repoResponse = await fetch("https://api.github.com/repos/" + repo, { headers, signal: AbortSignal.timeout(15000) });
  if (!repoResponse.ok) throw new Error("The connected GitHub account cannot access the private Mqaphi mailbox repository.");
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
  const token = await vscode.window.showInputBox({
    title: "Mqaphi — GitHub mailbox access",
    prompt: "Enter a fine-grained token stored only in VS Code SecretStorage. Select only the Mqaphi mailbox repository; grant Issues: Read and write and Metadata: Read-only. No Actions or Contents permission is needed.",
    password: true,
    ignoreFocusOut: true
  });
  if (!token?.trim()) return;
  try {
    const login = await validateToken(token.trim(), settings.mailboxRepo);
    await context.secrets.store(TOKEN_KEY, token.trim());
    vscode.window.showInformationMessage(`GitHub mailbox connected as ${login}. The token is stored in VS Code SecretStorage.`);
    // Connecting the mailbox also starts Mqaphi; the user should not need a
    // second manual start command after completing setup.
    await startMailbox(context);
  } catch (error) {
    vscode.window.showErrorMessage(error instanceof Error ? error.message : "GitHub mailbox validation failed.");
  }
}

function handleAgentMessage(line: string): void {
  try {
    const message = JSON.parse(line) as {
      type?: string; approvalId?: string; issueNumber?: number; taskId?: string;
      action?: string; details?: string; requestId?: string; workspaceRoot?: string | null;
      backups?: unknown[]; truncated?: boolean; error?: string; recordedAt?: string;
      gitBranch?: string | null; workspaceFilesChanged?: string[]; maxSlots?: number | null;
      occupiedSlots?: number | null; pendingApprovals?: number | null; assignments?: unknown[];
      availability?: "available" | "unavailable"; unavailableReason?: string
    };
    if (message.type === "dashboard_snapshot") {
      const commonFieldsValid = typeof message.recordedAt === "string" &&
        (typeof message.workspaceRoot === "string" || message.workspaceRoot === null) &&
        (typeof message.gitBranch === "string" || message.gitBranch === null) &&
        Array.isArray(message.workspaceFilesChanged);
      const unavailableSnapshotValid = message.availability === "unavailable" &&
        typeof message.unavailableReason === "string" &&
        message.maxSlots === null && message.occupiedSlots === null &&
        message.pendingApprovals === null && Array.isArray(message.assignments) &&
        message.assignments.length === 0;
      const availableSnapshotValid = (message.availability === undefined || message.availability === "available") &&
        Number.isInteger(message.maxSlots) && Number.isInteger(message.occupiedSlots) &&
        Number.isInteger(message.pendingApprovals) && Array.isArray(message.assignments);
      if (commonFieldsValid && (unavailableSnapshotValid || availableSnapshotValid)) {
        dashboardProvider?.update(message as unknown as DashboardSnapshot);
      } else {
        output.appendLine("Ignored invalid Mqaphi dashboard snapshot.");
      }
      return;
    }
    if (message.type === "workspace_backups_response") {
      if (!message.requestId || message.requestId !== pendingRecoveryRequestId) return;
      pendingRecoveryRequestId = undefined;
      if ((typeof message.workspaceRoot === "string" || message.workspaceRoot === null) &&
          Array.isArray(message.backups) && typeof message.truncated === "boolean") {
        recoveryProvider?.update({
          workspaceRoot: message.workspaceRoot,
          backups: message.backups as RecoverySnapshot["backups"],
          truncated: message.truncated,
          refreshedAt: new Date().toISOString(),
          ...(message.error ? { error: message.error } : {})
        });
      } else {
        output.appendLine("Ignored invalid Mqaphi recovery inventory response.");
      }
      return;
    }
    if (message.type !== "approval_required" || !message.approvalId || !agentProcess?.stdin) return;
    const child = agentProcess;
    void vscode.window.showWarningMessage(
      `Mqaphi task requests approval: ${message.action ?? "change"}\nIssue #${message.issueNumber ?? "?"} · Task ${message.taskId ?? "?"}\n${(message.details ?? "").slice(0, 2800)}`,
      { modal: true },
      "Approve",
      "Reject"
    ).then(choice => {
      child.stdin?.write(JSON.stringify({ type: "approval_response", approvalId: message.approvalId, approved: choice === "Approve" }) + "\n");
    }, error => output.appendLine(`Approval prompt failed: ${error instanceof Error ? error.message : "unknown error"}`));
  } catch {
    output.appendLine("Ignored malformed local agent event.");
  }
}

async function startMailboxInternal(context: vscode.ExtensionContext): Promise<void> {
  if (agentProcess && agentProcess.exitCode === null) {
    vscode.window.showInformationMessage("Mqaphi mailbox agent is already running.");
    return;
  }
  const workspace = workspaceRoot();
  const settings = config();
  const token = await context.secrets.get(TOKEN_KEY);
  let maxConcurrentTasks: number;
  let maxConcurrentAssignments: number;
  try {
    maxConcurrentTasks = parseConfiguredConcurrencyLimit(settings.maxConcurrentTasks, "maxConcurrentTasks");
    maxConcurrentAssignments = parseConfiguredConcurrencyLimit(settings.maxConcurrentAssignments, "maxConcurrentAssignments");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid Mqaphi concurrency configuration.";
    vscode.window.showErrorMessage(message);
    output.appendLine(`Mailbox startup blocked by invalid concurrency configuration: ${message}`);
    return;
  }
  if (!workspace) {
    const folderCount = vscode.workspace.workspaceFolders?.length ?? 0;
    vscode.window.showWarningMessage(folderCount > 1
      ? "Mqaphi requires exactly one open workspace folder. Close extra folders before starting."
      : "Open one project folder that ChatGPT should work in.");
    return;
  }
  const agentEntry = path.join(context.extensionPath, "agent", "agent.js");
  if (!fs.existsSync(agentEntry)) {
    vscode.window.showErrorMessage("The bundled mailbox agent is missing. Reinstall the latest Mqaphi VSIX.");
    return;
  }
  if (!token) {
    vscode.window.showWarningMessage("Connect the GitHub mailbox first.");
    return;
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_TOKEN: token,
    BRIDGE_WORKSPACE_ROOT: workspace,
    BRIDGE_MAILBOX_REPO: settings.mailboxRepo,
    BRIDGE_MAILBOX_ACTOR: settings.mailboxActor,
    BRIDGE_POLL_INTERVAL_MS: String(Math.max(30, settings.pollInterval) * 1000),
    BRIDGE_ALLOWED_GIT_REMOTE: settings.allowedGitRemote,
    BRIDGE_MAX_CONCURRENT_TASKS: String(maxConcurrentTasks),
    BRIDGE_MAX_CONCURRENT_ASSIGNMENTS: String(maxConcurrentAssignments),
    BRIDGE_MAX_TEXT_FILE_BYTES: String(Math.round(Math.min(50, Math.max(1, settings.maxTextFileSizeMb)) * 1024 * 1024))
  };
  output.appendLine(`Starting mailbox agent for ${settings.mailboxRepo}; workspace=${workspace}; poll=${settings.pollInterval}s.`);
  const child = spawn(process.execPath, [agentEntry], {
    cwd: context.extensionPath,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  agentProcess = child;
  agentWorkspaceRoot = workspace;
  child.stdout?.on("data", chunk => {
    if (agentProcess !== child) return;
    stdoutBuffer += chunk.toString();
    const parsed = splitCompleteLines(stdoutBuffer);
    stdoutBuffer = parsed.remainder;
    for (const line of parsed.lines) if (line.trim()) handleAgentMessage(line);
  });
  child.stderr?.on("data", chunk => {
    if (agentProcess === child) output.appendLine(chunk.toString().trimEnd());
  });
  child.on("error", error => {
    if (agentProcess === child) output.appendLine(`Mailbox agent process error: ${error.message}`);
  });
  child.on("exit", (code, signal) => {
    output.appendLine(`Mailbox agent exited (code=${code ?? "null"}, signal=${signal ?? "none"}).`);
    if (agentProcess === child) {
      agentProcess = undefined;
      agentWorkspaceRoot = undefined;
      stdoutBuffer = "";
      pendingRecoveryRequestId = undefined;
      recoveryProvider?.clear();
    }
  });
  await new Promise(resolve => setTimeout(resolve, 1000));
  if (agentProcess !== child || child.exitCode !== null) {
    vscode.window.showErrorMessage("Mailbox agent did not stay running. Check Mqaphi output channel.");
    return;
  }

}

function startMailbox(context: vscode.ExtensionContext): Promise<void> {
  if (startPromise) return startPromise;
  const pending = startMailboxInternal(context);
  const tracked = pending.finally(() => {
    if (startPromise === tracked) startPromise = undefined;
  });
  startPromise = tracked;
  return tracked;
}

async function requestAgentShutdown(child: ChildProcess, timeoutMs = 5_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("exit", finish);
      resolve();
    };
    const timer = setTimeout(() => {
      output.appendLine("Mailbox agent did not finish graceful shutdown; forcing process termination.");
      child.kill();
      finish();
    }, timeoutMs);
    child.once("exit", finish);
    child.stdin?.write(JSON.stringify({ type: "shutdown" }) + "\n", error => {
      if (error) output.appendLine(`Could not send graceful shutdown request: ${error.message}`);
    });
    child.stdin?.end();
  });
}

async function stopMailbox(): Promise<void> {
  if (!agentProcess) {
    vscode.window.showInformationMessage("Mqaphi mailbox agent is not running.");
    return;
  }
  const child = agentProcess;
  output.appendLine("Mailbox agent graceful shutdown requested.");
  await requestAgentShutdown(child);
  if (agentProcess === child) {
    agentProcess = undefined;
    agentWorkspaceRoot = undefined;
    stdoutBuffer = "";
  }
}

function ensureMailboxForCurrentWorkspace(context: vscode.ExtensionContext): Promise<void> {
  if (workspaceTransitionPromise) return workspaceTransitionPromise;
  const pending = (async () => {
    const workspace = workspaceRoot();
    if (agentProcess && agentProcess.exitCode === null && agentWorkspaceRoot !== workspace) {
      const previous = agentProcess;
      pendingRecoveryRequestId = undefined;
      recoveryProvider?.clear();
      output.appendLine("Workspace identity changed or became ambiguous. Invalidating the previous process binding before shutdown.");
      previous.stdin?.write(JSON.stringify({ type: "workspace_identity", workspaceRoot: workspace ?? null }) + "\n");
      await requestAgentShutdown(previous);
      if (agentProcess === previous) {
        agentProcess = undefined;
        agentWorkspaceRoot = undefined;
        stdoutBuffer = "";
      }
    }
    if (!workspace) {
      const folderCount = vscode.workspace.workspaceFolders?.length ?? 0;
      output.appendLine(folderCount > 1
        ? "Automatic startup blocked: multi-root workspace identity is ambiguous."
        : "Automatic startup deferred: no workspace folder is open.");
      return;
    }
    const token = await context.secrets.get(TOKEN_KEY);
    if (!token) {
      output.appendLine("Automatic startup skipped: no GitHub mailbox token is stored.");
      return;
    }
    if (!agentProcess) await startMailbox(context);
  })();
  const tracked = pending.finally(() => {
    if (workspaceTransitionPromise === tracked) workspaceTransitionPromise = undefined;
  });
  workspaceTransitionPromise = tracked;
  return tracked;
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("Mqaphi");
  recoveryProvider = new MqaphiRecoveryProvider();
  dashboardProvider = new MqaphiDashboardProvider();
  const dashboardView = vscode.window.createTreeView("mqaphi.dashboard", {
    treeDataProvider: dashboardProvider,
    showCollapseAll: true
  });
  const recoveryView = vscode.window.createTreeView("mqaphi.recovery", {
    treeDataProvider: recoveryProvider,
    showCollapseAll: true
  });
  context.subscriptions.push(output, recoveryProvider, recoveryView, dashboardProvider, dashboardView);
  context.subscriptions.push(
    vscode.commands.registerCommand("theBridge.showDashboard", async () => {
      await vscode.commands.executeCommand("workbench.view.explorer");
    }),
    vscode.commands.registerCommand("theBridge.refreshRecovery", async () => {
      const child = agentProcess;
      if (!child || child.exitCode !== null || !child.stdin) {
        vscode.window.showWarningMessage("Start the Mqaphi mailbox agent before refreshing the Recovery Centre.");
        return;
      }
      const requestId = randomUUID();
      pendingRecoveryRequestId = requestId;
      recoveryProvider?.clear();
      child.stdin.write(JSON.stringify({ type: "workspace_backups_request", requestId }) + "\n");
      await vscode.commands.executeCommand("workbench.view.explorer");
    }),
    vscode.commands.registerCommand("theBridge.connectMailbox", () => connectMailbox(context)),
    vscode.commands.registerCommand("theBridge.startMailbox", () => startMailbox(context)),
    vscode.commands.registerCommand("theBridge.stopMailbox", stopMailbox),
    vscode.commands.registerCommand("theBridge.showStatus", () => {
      output.show(true);
      vscode.window.showInformationMessage(`Mqaphi mailbox agent: ${agentProcess ? "running" : "stopped"}; workspace: ${workspaceRoot() ?? "not open"}`);
    })
  );

  // Restore polling after restart and when a workspace is opened after VS Code.
  // A single transition guard prevents duplicate processes; changing workspace
  // drains the old process before Mqaphi binds to the new selected root.
  const ensureStarted = () => {
    void ensureMailboxForCurrentWorkspace(context).catch(error => {
      output.appendLine(`Automatic startup failed: ${error instanceof Error ? error.message : "unknown error"}`);
    });
  };
  ensureStarted();
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(ensureStarted));
}

export async function deactivate(): Promise<void> {
  const child = agentProcess;
  agentProcess = undefined;
  agentWorkspaceRoot = undefined;
  stdoutBuffer = "";
  if (child) await requestAgentShutdown(child);
}
