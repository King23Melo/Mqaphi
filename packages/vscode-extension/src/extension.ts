import * as vscode from "vscode";
import { spawn, type ChildProcess, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { splitCompleteLines } from "./agent-output.js";
import fs from "node:fs";
import { MqaphiRecoveryProvider, type RecoverySnapshot } from "./recovery.js";
import { MqaphiDashboardProvider, type DashboardSnapshot } from "./dashboard.js";

const execFileAsync = promisify(execFile);
const TOKEN_KEY = "theBridge.githubMailboxToken";
const ARVELO_GATE_KEY = "mqaphi.arvelo.m0a0.gate.v1";
const ARVELO_TEST_REMOTE = "https://github.com/ketoecrafts/Arvelo-testing.git";
const ARVELO_PRODUCTION_REMOTE = "https://github.com/melusin90-pixel/Arvelo.git";
type ArveloGateEvidence = {
  version: 1; workspaceRoot: string; origin: string; branch: string; headSha: string;
  status: string; untrackedFiles: string[]; fingerprint: string; verifiedAt: string;
};
function normalizeRemote(value: string): string {
  return value.trim()
    .replace(/^git@github.com:/i, "https://github.com/")
    .replace(/^ssh:\/\/git@github\.com\//i, "https://github.com/")
    .replace(/^(?:https?|git):\/\/(?:[^/@]+@)?(?:www\.)?github\.com\//i, "https://github.com/")
    .replace(/\.git$/i, "").replace(/\/$/, "").toLowerCase();
}
async function gitValue(cwd: string, ...args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, { cwd, windowsHide: true, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 });
  return String(result.stdout).trim();
}
async function collectArveloM0Evidence(): Promise<ArveloGateEvidence> {
  const root = workspaceRoot();
  if (!root) throw new Error("M0 blocked: open exactly one workspace folder.");
  const actualRoot = await fs.promises.realpath(root);
  const inside = await gitValue(actualRoot, "rev-parse", "--show-toplevel");
  if (path.resolve(inside).toLowerCase() !== path.resolve(actualRoot).toLowerCase()) {
    throw new Error("M0 blocked: selected folder is not the Git repository root. Open the exact Arvelo repository root.");
  }
  const origin = await gitValue(actualRoot, "remote", "get-url", "origin");
  if (normalizeRemote(origin) !== normalizeRemote(ARVELO_TEST_REMOTE) || normalizeRemote(origin) === normalizeRemote(ARVELO_PRODUCTION_REMOTE)) {
    throw new Error("M0 blocked: origin must be ketoecrafts/Arvelo-testing. The production melusin90-pixel/Arvelo remote is prohibited.");
  }
  const [branch, headSha, status, untrackedRaw] = await Promise.all([
    gitValue(actualRoot, "branch", "--show-current"),
    gitValue(actualRoot, "rev-parse", "HEAD"),
    gitValue(actualRoot, "status", "--porcelain=v1", "--untracked-files=all"),
    gitValue(actualRoot, "ls-files", "--others", "--exclude-standard")
  ]);
  if (!branch || !/^[a-f0-9]{40,64}$/i.test(headSha)) throw new Error("M0 blocked: branch or exact HEAD SHA could not be verified.");
  const untrackedFiles = untrackedRaw ? untrackedRaw.split(/\r?\n/).filter(Boolean).sort() : [];
  const payload = { workspaceRoot: actualRoot, origin: normalizeRemote(origin), branch, headSha, status, untrackedFiles };
  return { version: 1, ...payload, fingerprint: createHash("sha256").update(JSON.stringify(payload)).digest("hex"), verifiedAt: new Date().toISOString() };
}
async function verifyArveloM0(context: vscode.ExtensionContext): Promise<void> {
  // Re-verification invalidates any prior A0 decision before evidence is collected.
  await context.globalState.update(ARVELO_GATE_KEY, undefined);
  if (agentProcess && agentProcess.exitCode === null) {
    const previous = agentProcess;
    output.appendLine("Invalidating the prior Arvelo A0 process binding before M0 re-verification.");
    await requestAgentShutdown(previous);
    if (agentProcess === previous) {
      agentProcess = undefined;
      agentWorkspaceRoot = undefined;
      stdoutBuffer = "";
    }
  }
  try {
    const evidence = await collectArveloM0Evidence();
    await context.globalState.update(ARVELO_GATE_KEY, { phase: "M0_VERIFIED", evidence });
    const summary = [
      "M0 workspace identity verified (read-only).",
      `Workspace: ${evidence.workspaceRoot}`,
      `Origin: ${evidence.origin}`,
      `Branch: ${evidence.branch}`,
      `HEAD: ${evidence.headSha}`,
      `Working-tree status: ${evidence.status || "clean"}`,
      `Untracked files (${evidence.untrackedFiles.length}):`,
      ...(evidence.untrackedFiles.length ? evidence.untrackedFiles : ["(none)"]),
      `Evidence SHA-256: ${evidence.fingerprint}`
    ].join("\n");
    output.appendLine(summary);
    output.show(true);
    const acceptanceSummary = [
      "M0 read-only verification completed. Review the full evidence and untracked-file inventory in the Mqaphi Output panel before accepting.",
      `Origin: ${evidence.origin}`,
      `Branch: ${evidence.branch}`,
      `HEAD: ${evidence.headSha}`,
      `Untracked files inventoried: ${evidence.untrackedFiles.length}`,
      `Evidence SHA-256: ${evidence.fingerprint}`
    ].join("\\n");
    const choice = await vscode.window.showInformationMessage(acceptanceSummary, { modal: true }, "Accept A0");
    if (choice !== "Accept A0") {
      vscode.window.showWarningMessage("M0 evidence saved. A0 remains unaccepted; Arvelo execution stays blocked.");
      return;
    }
    await context.globalState.update(ARVELO_GATE_KEY, { phase: "A0_ACCEPTED", evidence, acceptedAt: new Date().toISOString() });
    vscode.window.showInformationMessage("A0 accepted for this exact Arvelo workspace identity. Mqaphi will recheck the workspace root and origin before execution.");
    // Restart so the child process receives the newly accepted gate evidence.
    await ensureMailboxForCurrentWorkspace(context);
  } catch (error) {
    await context.globalState.update(ARVELO_GATE_KEY, undefined);
    const message = error instanceof Error ? error.message : "M0 verification failed.";
    output.appendLine(message);
    vscode.window.showErrorMessage(message);
  }
}
async function acceptedArveloGate(context: vscode.ExtensionContext, root: string): Promise<(ArveloGateEvidence & { accepted: boolean }) | undefined> {
  const saved = context.globalState.get<{ phase?: string; evidence?: ArveloGateEvidence }>(ARVELO_GATE_KEY);
  if ((saved?.phase !== "A0_ACCEPTED" && saved?.phase !== "M0_VERIFIED") || !saved.evidence) return undefined;
  const actualRoot = await fs.promises.realpath(root);
  if (path.resolve(actualRoot).toLowerCase() !== path.resolve(saved.evidence.workspaceRoot).toLowerCase()) return undefined;
  // Keep the requirement active even if origin has changed. The agent then
  // rejects that changed origin instead of treating it as an unrelated repo.
  return { ...saved.evidence, accepted: saved.phase === "A0_ACCEPTED" };
}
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
  const folders = vscode.workspace.workspaceFolders ?? [];
  // Assignment identity is ambiguous in a multi-root workspace. Fail closed
  // rather than silently binding the agent to whichever folder happens to be first.
  if (folders.length !== 1) return undefined;
  return path.resolve(folders[0]!.uri.fsPath);
}

function config() {
  const c = vscode.workspace.getConfiguration("theBridge");
  return {
    mailboxRepo: c.get<string>("mailboxRepo", "King23Melo/chatgpt-vscode-bridge"),
    mailboxActor: c.get<string>("mailboxActor", "King23Melo"),
    pollInterval: c.get<number>("pollIntervalSeconds", 30),
    allowedGitRemote: c.get<string>("allowedGitRemote", ""),
    maxConcurrentTasks: c.get<number>("maxConcurrentTasks", 3),
    maxConcurrentAssignments: c.get<number>("maxConcurrentAssignments", 3),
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
      gitBranch?: string | null; workspaceFilesChanged?: string[]; maxSlots?: number;
      occupiedSlots?: number; pendingApprovals?: number; assignments?: unknown[]
    };
    if (message.type === "dashboard_snapshot") {
      if (typeof message.recordedAt === "string" &&
          (typeof message.workspaceRoot === "string" || message.workspaceRoot === null) &&
          (typeof message.gitBranch === "string" || message.gitBranch === null) &&
          Array.isArray(message.workspaceFilesChanged) &&
          Number.isInteger(message.maxSlots) && Number.isInteger(message.occupiedSlots) &&
          Number.isInteger(message.pendingApprovals) && Array.isArray(message.assignments)) {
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
  const arveloGate = await acceptedArveloGate(context, workspace);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_TOKEN: token,
    BRIDGE_WORKSPACE_ROOT: workspace,
    BRIDGE_ARVELO_GATE_ACCEPTED: arveloGate ? "1" : "0",
    BRIDGE_ARVELO_GATE_REQUIRED: arveloGate ? "1" : "0",
    BRIDGE_ARVELO_GATE_WORKSPACE_ROOT: arveloGate?.workspaceRoot ?? "",
    BRIDGE_MAILBOX_REPO: settings.mailboxRepo,
    BRIDGE_MAILBOX_ACTOR: settings.mailboxActor,
    BRIDGE_POLL_INTERVAL_MS: String(Math.max(30, settings.pollInterval) * 1000),
    BRIDGE_ALLOWED_GIT_REMOTE: settings.allowedGitRemote,
    BRIDGE_MAX_CONCURRENT_TASKS: String(Math.min(3, Math.max(1, settings.maxConcurrentTasks))),
    BRIDGE_MAX_CONCURRENT_ASSIGNMENTS: String(Math.min(3, Math.max(1, settings.maxConcurrentAssignments))),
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
    vscode.commands.registerCommand("theBridge.verifyArveloM0A0", () => verifyArveloM0(context)),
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
