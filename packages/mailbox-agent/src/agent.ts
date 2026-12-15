import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { readdir, realpath, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { readWorkspaceFile, createWorkspaceFile, replaceWorkspaceFile, restoreWorkspaceBackup, inspectWorkspaceBackup, listWorkspaceBackups, preflightAssignmentWorkspace, assertSafeRelativePath, resolveWorkspaceFile, type BackupMetadata } from "./policy.js";
import { parseTask, isAuthorizedActor } from "./protocol.js";
import { AssignmentSlots, MutationLock, ApprovalRegistry, PendingInvalidations, runCheckpointedSequentially } from "./concurrency.js";
import { parseGitNameOnlyResult, gitPushRefspec, gitAddArguments, gitDiffArguments, validateGitPushRemote } from "./git-output.js";
import { makeDurableAssignment, transitionAssignment, recoverInterruptedAssignment, assignmentPlanFingerprint, bindAssignmentPlan, markAssignmentIntegrityFailure, checkpointAssignmentStep, applyLeadEngineerCommand, invalidateDurableDependents, countOccupiedSlots, parseLeadEngineerCommand, validateDurableAssignment, validateAssignmentCollection, assertAssignmentCanInitialize, assertAssignmentEnvelopeIdentity, hasAssignmentProgressMarker, type DurableAssignment } from "./assignment-lifecycle.js";
import { assertWorkspaceIdentity } from "./workspace-identity.js";
import { getIsolationReadiness } from "./isolation-readiness.js";
import { classifyAssignmentFailure } from "./failure-classification.js";
import { arveloGateRejection } from "./arvelo-gate.js";

const execFileAsync = promisify(execFile);

/**
 * Prefer invoking npm's JavaScript CLI with the current Node executable.
 * On Windows, timing out cmd.exe does not reliably terminate the npm.cmd
 * descendant, which can leave the assignment worker and its stdio handles
 * alive indefinitely. npm_execpath is supplied by npm when launched from an
 * npm script; the shell fallback is retained for direct extension launches.
 */
async function runNpmCli(args: string[], options: { cwd: string; timeout: number; windowsHide?: boolean; maxBuffer?: number }) {
  const npmCli = process.env.npm_execpath;
  if (npmCli && path.isAbsolute(npmCli)) {
    return await execFileAsync(process.execPath, [npmCli, ...args], options);
  }
  if (process.platform === "win32") {
    return await execFileAsync(process.env.ComSpec || "cmd.exe", ["/d", "/c", `npm.cmd ${args.map(value => `"${value.replace(/"/g, '\\"')}"`).join(" ")}`], options);
  }
  return await execFileAsync("npm", args, options);
}
const API = (() => {
  const configured = process.env.BRIDGE_TEST_API_URL;
  if (!configured) return "https://api.github.com";
  if (process.env.BRIDGE_TEST_MODE !== "1") {
    throw new Error("BRIDGE_TEST_API_URL is only accepted when BRIDGE_TEST_MODE=1.");
  }
  const endpoint = new URL(configured);
  const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (endpoint.protocol !== "http:" || !localHosts.has(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("Test API endpoint must be an unauthenticated localhost HTTP URL without query or fragment.");
  }
  return endpoint.origin;
})();
const repo = process.env.BRIDGE_MAILBOX_REPO || "King23Melo/chatgpt-vscode-bridge";
const allowedActor = (process.env.BRIDGE_MAILBOX_ACTOR || "King23Melo").toLowerCase();
const workspace = process.env.BRIDGE_WORKSPACE_ROOT;
let activeWorkspaceRoot: string | undefined = workspace;
const token = process.env.GITHUB_TOKEN;
const requestedPollMs = Number(process.env.BRIDGE_POLL_INTERVAL_MS || 60_000);
const pollMs = process.env.BRIDGE_TEST_MODE === "1"
  ? Math.max(25, Math.min(5_000, requestedPollMs))
  : Math.max(30_000, requestedPollMs);
const maxResultChars = 48_000;
const pendingApprovals = new ApprovalRegistry();
const processed = new Set<number>();
let stopping = false;

if (!workspace || !token) {
  console.error("Mqaphi mailbox agent requires BRIDGE_WORKSPACE_ROOT and GITHUB_TOKEN.");
  process.exit(2);
}

const input = createInterface({ input: process.stdin });
input.on("line", line => {
  try {
    const message = JSON.parse(line) as {
      type?: string; approvalId?: string; approved?: boolean; workspaceRoot?: string | null; requestId?: string
    };
    if (message.type === "workspace_identity") {
      activeWorkspaceRoot = typeof message.workspaceRoot === "string" ? message.workspaceRoot : undefined;
    } else if (message.type === "workspace_backups_request" && typeof message.requestId === "string" &&
        /^[A-Za-z0-9._-]{1,80}$/.test(message.requestId)) {
      const requestId = message.requestId;
      void (async () => {
        const workspaceRoot = await assertWorkspaceIdentity(workspace!, workspace!, activeWorkspaceRoot);
        const inventory = await listWorkspaceBackups(workspaceRoot);
        process.stdout.write(JSON.stringify({
          type: "workspace_backups_response", requestId, workspaceRoot, ...inventory
        }) + "\n");
      })().catch(error => {
        process.stdout.write(JSON.stringify({
          type: "workspace_backups_response",
          requestId,
          workspaceRoot: null,
          backups: [],
          truncated: false,
          error: error instanceof Error ? error.message.slice(0, 500) : "Recovery inventory failed."
        }) + "\n");
      });
    } else if (message.type === "approval_response" && message.approvalId) {
      pendingApprovals.resolve(message.approvalId, message.approved === true);
    } else if (message.type === "shutdown") {
      // IPC shutdown is portable across Windows, where SIGTERM cannot be
      // handled gracefully by a child process. The extension uses this path
      // before falling back to a forced process termination.
      void shutdown();
    }
  } catch { /* Ignore malformed local IPC messages. */ }
});

function apiHeaders(extra: Record<string, string> = {}) {
  return {
    Authorization: "Bearer " + token,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
    ...extra
  };
}

async function github<T>(route: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(API + route, {
    ...init,
    headers: apiHeaders((init.headers ?? {}) as Record<string, string>),
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub API ${response.status}: ${body.slice(0, 1200)}`);
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

async function ensureLabel(name: string, color: string) {
  try {
    await github(`/repos/${repo}/labels`, { method: "POST", body: JSON.stringify({ name, color, description: "Mqaphi local task mailbox state" }) });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("422")) throw error;
  }
}

async function postComment(number: number, marker: string, payload: unknown) {
  const json = JSON.stringify(payload);
  const safe = json.length > maxResultChars ? JSON.stringify({ truncated: true, preview: json.slice(0, maxResultChars - 200), note: "Result exceeded the mailbox comment limit. Request a smaller range." }) : json;
  await github(`/repos/${repo}/issues/${number}/comments`, {
    method: "POST",
    body: JSON.stringify({ body: `<!-- ${marker} -->\nMqaphi result:\n\n${safe}` })
  });
}

async function updateLabels(issue: any, state: "complete" | "failed" | "running" | "review" | "blocked" | "invalidated" | "rejected" | "queued") {
  const names = (issue.labels ?? []).map((label: any) => typeof label === "string" ? label : label.name)
    .filter((name: string) => !["bridge-complete","bridge-failed","bridge-running","bridge-review","bridge-blocked","bridge-invalidated","bridge-rejected"].includes(name));
  const label = state === "queued" ? undefined : ({ complete: "bridge-complete", failed: "bridge-failed", running: "bridge-running", review: "bridge-review", blocked: "bridge-blocked", invalidated: "bridge-invalidated", rejected: "bridge-rejected" } as const)[state];
  if (label) names.push(label);
  await github(`/repos/${repo}/issues/${issue.number}`, { method: "PATCH", body: JSON.stringify({ labels: names }) });
}

const STATE_MARKER = "bridge-assignment-state:v1";
const stateCache = new Map<string, DurableAssignment>();
let mailboxDiagnosticsSnapshot: Record<string, unknown> | undefined;


async function fetchAllIssueComments(issueNumber: number): Promise<any[]> {
  const all: any[] = [];
  for (let page = 1; page <= 100; page++) {
    const batch = await github<any[]>(`/repos/${repo}/issues/${issueNumber}/comments?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
  // Never reconstruct from a silently truncated history: the newest durable
  // checkpoint or Lead Engineer command may be beyond the fetched range.
  throw new Error(`Issue #${issueNumber} exceeds the 10,000-comment recovery limit; refusing to use potentially stale assignment state.`);
}

async function readAssignmentState(issueNumber: number, task: ReturnType<typeof parseTask>): Promise<DurableAssignment | undefined> {
  const comments = await fetchAllIssueComments(issueNumber);
  let latest: DurableAssignment | undefined;
  for (const comment of comments) {
    if (!isAuthorizedActor(comment.user?.login, allowedActor)) continue;
    const body = String(comment.body ?? "");
    const markerText = "<!-- bridge-assignment-state:v1 -->";
    const markerIndex = body.indexOf(markerText);
    if (markerIndex < 0) continue;
    const stateJson = body.slice(markerIndex + markerText.length).trim();
    try {
      const parsed = validateDurableAssignment(JSON.parse(stateJson));
      // Return the issue's existing record even if the current task envelope was edited.
      // ensureAssignmentState will convert identity drift into a held failure.
      if (latest && parsed.revision === latest.revision && JSON.stringify(parsed) !== JSON.stringify(latest)) {
        throw new Error(`Conflicting durable assignment records share revision ${parsed.revision} on issue #${issueNumber}.`);
      }
      if (!latest || parsed.revision > latest.revision) latest = parsed;
    } catch { throw new Error(`Corrupt durable assignment state on issue #${issueNumber}; refusing execution.`); }
  }
  return latest;
}

/**
 * Untrusted issue authors are never parsed, scheduled, or used as a source of
 * executable task envelopes. A previously trusted durable record may still
 * repair stale convenience labels, but only when the issue already carries a
 * lifecycle label and the record itself was authored by an allowed actor.
 */
async function reconcileTrustedLabelsForUntrustedIssues(issues: any[]): Promise<void> {
  const lifecycleLabels = ["bridge-complete", "bridge-failed", "bridge-running", "bridge-review", "bridge-blocked", "bridge-invalidated", "bridge-rejected"];
  for (const issue of issues) {
    if (issue.pull_request || isAuthorizedActor(issue.user?.login, allowedActor)) continue;
    const actual = (issue.labels ?? []).map((label: any) => typeof label === "string" ? label : label.name);
    if (!actual.some((name: string) => lifecycleLabels.includes(name))) continue;
    try {
      const comments = await fetchAllIssueComments(issue.number);
      let latest: DurableAssignment | undefined;
      for (const comment of comments) {
        if (!isAuthorizedActor(comment.user?.login, allowedActor)) continue;
        const body = String(comment.body ?? "");
        const marker = "<!-- bridge-assignment-state:v1 -->";
        const index = body.indexOf(marker);
        if (index < 0) continue;
        let parsed: DurableAssignment;
        try { parsed = validateDurableAssignment(JSON.parse(body.slice(index + marker.length).trim())); }
        catch { throw new Error("Corrupt trusted durable assignment record."); }
        if (parsed.issueNumber !== issue.number) throw new Error("Trusted durable assignment record has a mismatched issue number.");
        if (latest && parsed.revision === latest.revision && JSON.stringify(parsed) !== JSON.stringify(latest)) {
          throw new Error("Conflicting trusted durable assignment records share a revision.");
        }
        if (!latest || parsed.revision > latest.revision) latest = parsed;
      }
      if (!latest) continue;
      const label = latest.state === "running" ? "running" :
        latest.state === "failed-awaiting-resolution" ? "failed" :
        latest.state === "agent-succeeded-awaiting-review" ? "review" :
        latest.state === "lead-engineer-accepted" || latest.state === "cancelled" ? "complete" :
        latest.state === "invalidated-dependency-review" ? "invalidated" :
        latest.state === "blocked" ? "blocked" : "queued";
      const expected = label === "queued" ? undefined : `bridge-${label}`;
      if ((expected ? !actual.includes(expected) : lifecycleLabels.some(name => actual.includes(name))) ||
          actual.some((name: string) => lifecycleLabels.includes(name) && name !== expected)) {
        await updateLabels(issue, label);
      }
    } catch (error) {
      console.error(`Trusted lifecycle-label reconciliation failed for untrusted issue #${issue.number}: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }
}

async function persistAssignmentState(issue: any, record: DurableAssignment): Promise<void> {
  // The revisioned issue comment is the durable source of truth. Do not expose
  // the new revision through the in-memory cache until GitHub confirms the write.
  await github(`/repos/${repo}/issues/${issue.number}/comments`, {
    method: "POST",
    body: JSON.stringify({ body: `<!-- ${STATE_MARKER} -->\n${JSON.stringify(record)}` })
  });
  stateCache.set(record.assignmentId, record);
  const label = record.state === "running" ? "running" :
    record.state === "failed-awaiting-resolution" ? "failed" :
    record.state === "paused-at-checkpoint" ? "blocked" :
    record.state === "agent-succeeded-awaiting-review" ? "review" : record.state === "lead-engineer-accepted" ? "complete" :
    record.state === "invalidated-dependency-review" ? "invalidated" :
    record.state === "blocked" ? "blocked" : record.state === "cancelled" ? "complete" : "queued";
  try { await updateLabels(issue, label === "queued" ? "blocked" : label); }
  catch (error) {
    // Labels are a convenience view; the revisioned comment remains authoritative.
    console.error(`Could not update lifecycle label for assignment ${record.assignmentId}: ${error instanceof Error ? error.message : "unknown"}`);
  }
}

async function assertTaskWorkspaceIdentity(task: ReturnType<typeof parseTask>): Promise<string> {
  if (task.operation !== "assignment.execute") throw new Error("Workspace identity binding is required for assignment execution.");
  const expected = task.args.expectedWorkspaceRoot;
  if (typeof expected !== "string") throw new Error("Assignment expectedWorkspaceRoot is missing.");
  return await assertWorkspaceIdentity(expected, workspace!, activeWorkspaceRoot);
}

async function ensureAssignmentState(issue: any, task: ReturnType<typeof parseTask>): Promise<DurableAssignment> {
  // Serialize identity/fingerprint checks with execution checkpoints and Lead Engineer decisions.
  return await withMutationLock(async () => {
  const assignmentId = String(task.args.assignmentId ?? task.taskId);
  const dependsOn = Array.isArray(task.args.dependsOn) ? task.args.dependsOn as string[] : [];
  const planSha256 = assignmentPlanFingerprint(task);
  let record = await readAssignmentState(issue.number, task);
  if (!record) {
    const labels = (issue.labels ?? []).map((label: any) => typeof label === "string" ? label : String(label.name ?? ""));
    const priorComments = await fetchAllIssueComments(issue.number);
    const hasProgress = hasAssignmentProgressMarker(priorComments.map(comment => String(comment.body ?? "")));
    assertAssignmentCanInitialize(false, stateCache.has(assignmentId), labels, hasProgress);
    record = makeDurableAssignment({ assignmentId, issueNumber: issue.number, taskId: task.taskId, dependsOn, planSha256, expectedWorkspaceRoot: String(task.args.expectedWorkspaceRoot), envelopeRevision: Number(task.args.assignmentRevision) });
    await persistAssignmentState(issue, record);
  } else {
    try {
      assertAssignmentEnvelopeIdentity(record, {
        assignmentId, issueNumber: issue.number, taskId: task.taskId, dependsOn,
        expectedWorkspaceRoot: String(task.args.expectedWorkspaceRoot),
        envelopeRevision: Number(task.args.assignmentRevision)
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Assignment identity validation failed.";
      const updated = markAssignmentIntegrityFailure(record, reason);
      if (updated !== record) {
        record = updated;
        await persistAssignmentState(issue, record);
      }
      return record;
    }
    try {
      const bound = bindAssignmentPlan(record, planSha256);
      if (bound !== record) {
        record = bound;
        await persistAssignmentState(issue, record);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Assignment plan integrity check failed.";
      // Executable work becomes a held failure; already completed work is
      // moved to review without consuming a worker slot.
      const updated = markAssignmentIntegrityFailure(record, reason);
      if (updated !== record) {
        record = updated;
        await persistAssignmentState(issue, record);
      }
    }
  }
  stateCache.set(assignmentId, record);
  return record;
  });
}

async function applyLeadEngineerCommands(issues: any[], records: DurableAssignment[]): Promise<DurableAssignment[]> {
  const byId = new Map(records.map(record => [record.assignmentId, record]));
  for (const issue of issues) {
    // Lead Engineer commands are meaningful only on issues with durable assignment records.
    // Avoid serial comment-history reads for ordinary mailbox tasks; this also keeps
    // diagnostics dispatch responsive when the mailbox spans multiple API pages.
    if (!records.some(record => record.issueNumber === issue.number)) continue;
    const comments = await fetchAllIssueComments(issue.number);
    for (const comment of comments) {
      const receiptMarker = `<!-- bridge-command-receipt:${comment.id} -->`;
      if (comments.some(item => String(item.body ?? "").includes(receiptMarker)) || !isAuthorizedActor(comment.user?.login, allowedActor)) continue;
      let command;
      const commandBody = String(comment.body ?? "").trim();
      try { command = parseLeadEngineerCommand(commandBody); }
      catch (error) {
        const message = error instanceof Error ? error.message : "Invalid command.";
        console.error(`Invalid Lead Engineer command on issue #${issue.number}: ${message}`);
        await postComment(issue.number, `bridge-command-error:${comment.id}`, {
          ok: false,
          command: commandBody.slice(0, 700),
          error: message,
          expectedSyntax: "/mqaphi reject <assignmentId> -- <reason> (legacy /bridge alias also accepted)",
          instruction: "Post a corrected command as a new issue comment. The original command was not applied."
        });
        await postComment(issue.number, `bridge-command-receipt:${comment.id}`, { commentId: comment.id, status: "rejected" });
        continue;
      }
      if (!command) {
        if (/^\/(?:mqaphi|bridge)\b/i.test(commandBody)) {
          await postComment(issue.number, `bridge-command-error:${comment.id}`, {
            ok: false,
            command: commandBody.slice(0, 700),
            error: "Unrecognized Mqaphi command or invalid syntax.",
            expectedSyntax: "/mqaphi accept <assignmentId> | /mqaphi reject <assignmentId> -- <reason> | /mqaphi resolve <assignmentId> resume|cancel (legacy /bridge alias also accepted)",
            instruction: "Post a corrected command as a new issue comment. The original command was not applied."
          });
          await postComment(issue.number, `bridge-command-receipt:${comment.id}`, { commentId: comment.id, status: "rejected" });
        }
        continue;
      }
      const target = byId.get(command.assignmentId);
      if (!target) {
        // A syntactically valid command that names no current assignment must
        // not remain silently pending forever. Record a durable rejection so
        // the author can correct the ID and post a new command.
        await postComment(issue.number, `bridge-command-error:${comment.id}`, {
          ok: false, command: commandBody.slice(0, 700),
          error: `Assignment ${command.assignmentId} was not found in the current durable mailbox.`,
          instruction: "Verify the assignment ID and post a corrected command as a new issue comment."
        });
        await postComment(issue.number, `bridge-command-receipt:${comment.id}`, { commentId: comment.id, status: "rejected" });
        continue;
      }
      if (target.issueNumber !== issue.number) {
        console.error(`Rejecting Lead Engineer command for ${command.assignmentId}: command must be posted on its assignment issue.`);
        await postComment(issue.number, `bridge-command-error:${comment.id}`, {
          ok: false, command: commandBody.slice(0, 700),
          error: "The command must be posted on the issue belonging to the target assignment.",
          instruction: "Post the command as a new comment on the target assignment issue."
        });
        await postComment(issue.number, `bridge-command-receipt:${comment.id}`, { commentId: comment.id, status: "rejected" }); continue;
      }
      let rejectionPropagationPending = false;
      try {
        // Do not accept or reopen an assignment while its prior process is still unwinding.
        // Leave the command unhandled; the next poll will apply it after that task exits.
        if ((command.action === "resolve" || command.action === "accept") && activeTasks.has(issue.number)) continue;
        if (command.action === "reject") {
          // Serialize rejection with mutation execution and durable step checkpoints.
          // A rejection cannot race a side effect or be overwritten by its checkpoint.
          await withMutationLock(async () => {
            const latestRecords: DurableAssignment[] = [];
            for (const record of byId.values()) {
              const issueForRecord = issues.find(x => x.number === record.issueNumber);
              if (!issueForRecord) { latestRecords.push(record); continue; }
              const latest = await readAssignmentState(record.issueNumber, parseTask(issueForRecord.body));
              latestRecords.push(latest ?? record);
            }
            const latestTarget = latestRecords.find(record => record.assignmentId === command.assignmentId);
            if (!latestTarget) throw new Error("Assignment durable state is unavailable.");
            applyLeadEngineerCommand(latestTarget, command, comment.user.login);
            const affected = invalidateDurableDependents(latestRecords, command.assignmentId, comment.user.login, command.reason);
            const affectedIds = affected
              .filter(item => item.state === "invalidated-dependency-review")
              .map(item => item.assignmentId);
            // Hold all affected assignments in memory before the first remote write.
            // If persistence partially fails, active processes still stop before another step.
            pendingInvalidations.hold(affectedIds);
            rejectionPropagationPending = true;
            for (const item of affected) {
              const original = byId.get(item.assignmentId);
              if (original && item.revision > original.revision) {
                const issueForItem = issues.find(x => x.number === item.issueNumber);
                if (issueForItem) await persistAssignmentState(issueForItem, item);
                byId.set(item.assignmentId, item);
              } else if (original && item.revision === original.revision) {
                byId.set(item.assignmentId, item);
              }
            }
            pendingInvalidations.release(affectedIds);
            rejectionPropagationPending = false;
          });
        } else {
          await withMutationLock(async () => {
            const latest = await readAssignmentState(issue.number, parseTask(issue.body)) ?? target;
            const updated = applyLeadEngineerCommand(latest, command, comment.user.login);
            await persistAssignmentState(issue, updated);
            byId.set(command.assignmentId, updated);
          });
          if (command.action === "resolve") {
            assignmentReleases.get(issue.number)?.();
            assignmentReleases.delete(issue.number);
            processed.delete(issue.number);
          }
        }
        await postComment(issue.number, `bridge-command-receipt:${comment.id}`, { commentId: comment.id, status: "processed" });
      } catch (error) {
        const message = error instanceof Error ? error.message : "invalid transition";
        console.error(`Lead Engineer command processing failed on issue #${issue.number}: ${message}`);
        // A transient GitHub/network failure must not consume the command. In
        // particular, rejection propagation may have persisted only part of
        // its dependent chain; an idempotent replay completes the remaining writes.
        const retryable = /GitHub API (?:408|429|5\d\d)|fetch failed|timed out|timeout|ECONN|EAI_AGAIN|ENOTFOUND|socket|network|rate limit|aborted/i.test(message);
        // Once a rejection has begun propagating, never consume its command on
        // failure. The in-memory guard remains held and the next poll retries.
        if (!(command.action === "reject" && rejectionPropagationPending) && !retryable) {
          // Do not label an unapplied command as processed. Persist the reason
          // and a rejected receipt; if either write fails, the next poll retries.
          await postComment(issue.number, `bridge-command-error:${comment.id}`, {
            ok: false, command: commandBody.slice(0, 700), error: message.slice(0, 1200),
            instruction: "The command was not applied. Inspect the reported state and post a corrected command if appropriate."
          });
          await postComment(issue.number, `bridge-command-receipt:${comment.id}`, { commentId: comment.id, status: "rejected" });
        }
        // A state transition can be durable while its receipt write is not.
        // Do not process later commands on this issue until this command has a
        // durable receipt; otherwise a later transition could make exact replay
        // ambiguous and misclassify the earlier command after a restart.
        if (retryable || (command.action === "reject" && rejectionPropagationPending)) break;
      }
    }
  }
  return [...byId.values()];
}

async function approval(issueNumber: number, taskId: string, action: string, details: string): Promise<boolean> {
  const approvalId = crypto.randomUUID();
  // Register before notifying the extension so even an immediate response cannot
  // arrive before the correlation ID is ready to resolve.
  const decision = pendingApprovals.request(approvalId, 5 * 60_000);
  process.stdout.write(JSON.stringify({ type: "approval_required", approvalId, issueNumber, taskId, action, details: details.slice(0, 3000) }) + "\n");
  return await decision;
}

async function runGitResult(args: string[], timeout = 30_000): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync("git", args, { cwd: workspace, timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
  return { stdout: stdout.slice(0, maxResultChars), stderr: stderr.slice(0, 10_000) };
}

async function runGit(args: string[], timeout = 30_000): Promise<string> {
  const result = await runGitResult(args, timeout);
  return (result.stdout + (result.stderr ? "\n" + result.stderr : "")).slice(0, maxResultChars);
}

type GitPushTarget = { branch: string; remote: string; commitSha: string };

function displayGitRemote(remote: string): string {
  try {
    const parsed = new URL(remote);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return remote.replace(/\/\/[^/@]+@/, "//[credentials-redacted]@");
  }
}

async function inspectGitPushTarget(): Promise<GitPushTarget> {
  const expectedRemote = process.env.BRIDGE_ALLOWED_GIT_REMOTE;
  if (!expectedRemote) throw new Error("Git push is disabled until an allowed origin URL is configured locally.");
  const remote = (await runGit(["remote", "get-url", "origin"])).trim();
  validateGitPushRemote(remote);
  if (remote !== expectedRemote) throw new Error("Origin does not exactly match the locally configured allowed repository.");
  const branch = (await runGit(["branch", "--show-current"])).trim();
  if (!branch || ["main", "master", "production"].includes(branch.toLowerCase())) {
    throw new Error("Push from protected branch is blocked.");
  }
  await runGit(["check-ref-format", "--branch", branch]);
  const commitSha = (await runGit(["rev-parse", "HEAD"])).trim();
  // Validate the exact branch/commit pair before asking for approval.
  gitPushRefspec(branch, commitSha);
  return { branch, remote, commitSha };
}

async function execute(issueNumber: number, task: ReturnType<typeof parseTask>, approvalGranted = false, approvedBackupSnapshot?: BackupMetadata, approvedGitPushTarget?: GitPushTarget, expectedWorkspaceRoot?: string) {
  // M0/A0 is a live execution precondition, not a one-time poll check.
  // Revalidate immediately before every atomic operation so origin changes
  // between assignment steps (or while waiting for the mutation lane) fail closed.
  await assertArveloWorkspaceGate();
  if (expectedWorkspaceRoot) await assertWorkspaceIdentity(expectedWorkspaceRoot, workspace!, activeWorkspaceRoot);
  const a = task.args;
  switch (task.operation) {
    case "workspace.status": {
      const workspacePath = await realpath(workspace!);
      const status = await runGit(["status", "--short", "--branch"]);
      return { workspacePath, status };
    }
    case "workspace.backups": {
      return await listWorkspaceBackups(workspace!);
    }
    case "workspace.isolation.status": {
      // This is deliberately read-only. The mailbox cannot enable or execute worktrees.
      return getIsolationReadiness();
    }
    case "workspace.diagnostics": {
      const workspacePath = await realpath(workspace!);
      const readinessIssues: string[] = [];
      const [git, nodeModules, disk, manifest] = await Promise.all([
        (async () => {
          try {
            const [branch, commitSha, status] = await Promise.all([
              runGit(["branch", "--show-current"], 2_500),
              runGit(["rev-parse", "HEAD"], 2_500),
              runGit(["status", "--short", "--branch"], 2_500)
            ]);
            return { available: true, branch: branch.trim(), commitSha: commitSha.trim(), status };
          } catch (error) {
            readinessIssues.push("Git repository status could not be inspected.");
            return { available: false, error: error instanceof Error ? error.message.slice(0, 500) : "Git inspection failed." };
          }
        })(),
        stat(path.join(workspace!, "node_modules")).then(info => info.isDirectory()).catch(() => false),
        statfs(workspace!).then(info => ({
          availableBytes: Number(info.bavail) * Number(info.bsize),
          totalBytes: Number(info.blocks) * Number(info.bsize)
        })).catch(() => undefined),
        readWorkspaceFile(workspace!, "package.json").then(file => {
          try { return JSON.parse(file.content) as { packageManager?: unknown; scripts?: Record<string, unknown> }; }
          catch { throw new Error("package.json contains invalid JSON."); }
        }).catch(error => {
          readinessIssues.push(error instanceof Error ? error.message : "package.json could not be read.");
          return undefined;
        })
      ]);
      const nodeVersion = process.version;
      let npmVersion = "unavailable";
      try {
        const version = await runNpmCli(["--version"], {
          cwd: workspace!, timeout: 2_500, windowsHide: true, maxBuffer: 64 * 1024
        });
        npmVersion = version.stdout.trim().slice(0, 80);
      } catch {
        readinessIssues.push("npm version could not be determined.");
      }
      if (!nodeModules) readinessIssues.push("node_modules is not present; dependencies may not be installed.");
      if (!git.available) readinessIssues.push("Workspace is not confirmed as a usable Git repository.");
      if (!disk) readinessIssues.push("Available disk space could not be determined.");
      return {
        schemaVersion: 1,
        workspacePath,
        runtime: { node: nodeVersion, npm: npmVersion, platform: process.platform, architecture: process.arch },
        git,
        project: manifest ? {
          packageManager: typeof manifest.packageManager === "string" ? manifest.packageManager : "unspecified",
          scripts: Object.keys(manifest.scripts ?? {}).sort(),
          nodeModulesPresent: nodeModules
        } : { manifestAvailable: false, nodeModulesPresent: nodeModules },
        disk: disk ?? { available: false },
        readiness: { ready: readinessIssues.length === 0, issues: readinessIssues },
        mailbox: mailboxDiagnosticsSnapshot ?? { available: false, reason: "Mailbox lifecycle snapshot has not been collected yet." }
      };
    }
    case "workspace.list": {
      const requested = typeof a.directory === "string" ? a.directory : ".";
      if (requested !== ".") assertSafeRelativePath(requested);
      const canonicalRoot = await realpath(workspace!);
      const absolute = await realpath(path.resolve(canonicalRoot, requested));
      const relative = path.relative(canonicalRoot, absolute);
      if ((relative && relative.startsWith("..")) || path.isAbsolute(relative) || !(await stat(absolute)).isDirectory()) throw new Error("Directory escapes the workspace or is not a directory.");
      if (relative) assertSafeRelativePath(relative);
      const entries = await readdir(absolute, { withFileTypes: true });
      const blocked = new Set([".git", "node_modules", "dist", "out", "coverage", ".next", ".ssh", ".aws", ".azure", ".config", "secrets", "credentials"]);
      return { directory: requested, entries: entries.filter(e => !e.name.startsWith(".") && !blocked.has(e.name.toLowerCase()))
        .map(e => ({ name: e.name, type: e.isDirectory() ? "directory" : e.isFile() ? "file" : "other" })) };
    }
    case "workspace.read": {
      if (typeof a.path !== "string") throw new Error("path is required.");
      const file = await readWorkspaceFile(workspace!, a.path);
      const lines = file.content.split(/\r?\n/);
      const startLine = Math.max(1, Number.isInteger(a.startLine) ? Number(a.startLine) : 1);
      const maxLines = Math.min(500, Math.max(1, Number.isInteger(a.maxLines) ? Number(a.maxLines) : 300));
      const selectedLines = lines.slice(startLine - 1, startLine - 1 + maxLines);
      let selected = selectedLines.join("\n");
      const wasCharTruncated = selected.length > 30_000;
      if (wasCharTruncated) selected = selected.slice(0, 30_000);
      const consumedLines = selected.split("\n").length;
      const nextStartLine = startLine - 1 + consumedLines < lines.length ? startLine + consumedLines : null;
      return { path: file.path, sha256: file.sha256, totalLines: lines.length, startLine, nextStartLine, content: selected, truncated: wasCharTruncated || nextStartLine !== null };
    }
    case "workspace.search": {
      if (typeof a.query !== "string" || !a.query.trim()) throw new Error("query is required.");
      const query = a.query.toLowerCase();
      const results: Array<{ path: string; line: number; text: string }> = [];
      const blocked = new Set([".git", "node_modules", "dist", "out", "coverage", ".next", ".ssh", ".aws", ".azure", ".config", "secrets", "credentials"]);
      async function walk(dir: string, rel: string, depth: number): Promise<void> {
        if (depth > 8 || results.length >= 100) return;
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (entry.name.startsWith(".") || blocked.has(entry.name.toLowerCase())) continue;
          const childRel = rel ? path.join(rel, entry.name) : entry.name;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full, childRel, depth + 1);
          else if (entry.isFile()) {
            try {
              const file = await readWorkspaceFile(workspace!, childRel);
              const lines = file.content.split(/\r?\n/);
              for (let i = 0; i < lines.length && results.length < 100; i++) {
                const line = lines[i] ?? "";
                if (line.toLowerCase().includes(query)) results.push({ path: childRel, line: i + 1, text: line.slice(0, 300) });
              }
            } catch { /* Ignore binary, protected and oversized files. */ }
          }
        }
      }
      await walk(workspace!, "", 0);
      return { matches: results, truncated: results.length >= 100 };
    }
    case "workspace.install": {
      const manifest = await readWorkspaceFile(workspace!, "package.json");
      JSON.parse(manifest.content);
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation,
        "Run npm install --no-audit --no-fund in the selected workspace. This may update package-lock.json and node_modules and may execute package lifecycle scripts.");
      if (!approved) throw new Error("Local user denied or did not approve dependency installation.");
      try {
        const { stdout, stderr } = await runNpmCli(["install", "--no-audit", "--no-fund"], {
          cwd: workspace!, timeout: 15 * 60_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024
        });
        return { command: "npm install --no-audit --no-fund", exitCode: 0, stdout: stdout.slice(0, maxResultChars), stderr: stderr.slice(0, 10_000) };
      } catch (error) {
        const e = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        return { command: "npm install --no-audit --no-fund", exitCode: e.code ?? 1, stdout: (e.stdout ?? "").slice(0, maxResultChars), stderr: (e.stderr ?? e.message ?? "").slice(0, 10_000) };
      }
    }
    case "workspace.validate": {
      const script = a.script;
      if (typeof script !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/.test(script)) {
        throw new Error("A safe npm script name is required; the named script must exist in package.json.");
      }
      const manifest = await readWorkspaceFile(workspace!, "package.json");
      const packageJson = JSON.parse(manifest.content) as { scripts?: Record<string, unknown> };
      if (!packageJson.scripts || typeof packageJson.scripts[script] !== "string") {
        throw new Error(`The selected workspace package.json does not define the ${script} script.`);
      }
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation, `Run npm run ${script} in the selected workspace. Project scripts execute local code.`);
      if (!approved) throw new Error("Local user denied or did not approve validation execution.");
      try {
        const { stdout, stderr } = await runNpmCli(["run", script], {
          cwd: workspace!, timeout: 10 * 60_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024
        });
        return { script, exitCode: 0, stdout: stdout.slice(0, maxResultChars), stderr: stderr.slice(0, 10_000) };
      } catch (error) {
        const e = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        return { script, exitCode: e.code ?? 1, stdout: (e.stdout ?? "").slice(0, maxResultChars), stderr: (e.stderr ?? e.message ?? "").slice(0, 10_000) };
      }
    }
    case "workspace.create": {
      if (typeof a.path !== "string" || typeof a.content !== "string") throw new Error("path and content are required.");
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation, `Create new workspace file ${a.path}; existing files will never be overwritten.`);
      if (!approved) throw new Error("Local user denied or did not approve the file creation.");
      return await createWorkspaceFile(workspace!, a.path, a.content);
    }
    case "workspace.write": {
      if (typeof a.path !== "string" || typeof a.content !== "string" || typeof a.expectedSha256 !== "string") throw new Error("path, content and expectedSha256 are required.");
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation, `Replace ${a.path} after verifying the current SHA-256.`);
      if (!approved) throw new Error("Local user denied or did not approve the file change.");
      return await replaceWorkspaceFile(workspace!, a.path, a.content, a.expectedSha256);
    }

    case "workspace.restore": {
      if (typeof a.backupId !== "string") throw new Error("backupId is required; arbitrary backup paths are not accepted.");
      const inspected = approvedBackupSnapshot ? undefined : await inspectWorkspaceBackup(workspace!, a.backupId);
      const snapshot = approvedBackupSnapshot ?? inspected!.metadata;
      const details = `Restore ${snapshot.relativePath} from backup ${a.backupId}; recorded SHA-256 ${snapshot.sha256}. The current file will first be preserved as a new safety backup.`;
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation, details);
      if (!approved) throw new Error("Local user denied or did not approve backup restoration.");
      return await restoreWorkspaceBackup(workspace!, a.backupId, snapshot);
    }
    case "git.diff": {
      const nameResult = parseGitNameOnlyResult(await runGitResult(["diff", "--name-only", "-z", "--"]));
      const names = nameResult.files;
      const safeNames = names.filter(name => {
        try { assertSafeRelativePath(name); return true; } catch { return false; }
      });
      const chunks: string[] = [];
      for (const name of safeNames.slice(0, 100)) {
        chunks.push(await runGit(gitDiffArguments(name)));
        if (chunks.join("\n").length > maxResultChars) break;
      }
      return { files: safeNames, diff: chunks.join("\n").slice(0, maxResultChars), omittedProtectedFiles: names.length - safeNames.length, diagnostics: nameResult.diagnostics };
    }
    case "git.create_branch": {
      const name = a.name;
      if (typeof name !== "string" || !/^[A-Za-z0-9._/-]{1,100}$/.test(name) || name.startsWith("-") || name.includes("..") || name.endsWith("/")) throw new Error("Invalid branch name.");
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation, `Create local Git branch ${name}.`);
      if (!approved) throw new Error("Local user denied or did not approve branch creation.");
      return { output: await runGit(["switch", "-c", name]) };
    }
    case "git.commit": {
      const paths = a.paths;
      const message = a.message;
      if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50 || !paths.every(p => typeof p === "string") ||
          typeof message !== "string" || !message.trim() || message.length > 200) throw new Error("A bounded path list and commit message are required.");
      for (const p of paths as string[]) { assertSafeRelativePath(p); await resolveWorkspaceFile(workspace!, p); }
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation, `Stage ${paths.length} selected paths and create commit: ${message}`);
      if (!approved) throw new Error("Local user denied or did not approve the commit.");
      await runGit(gitAddArguments(paths as string[]));
      return { output: await runGit(["commit", "-m", message]) };
    }
    case "git.push": {
      const approvalTarget = approvedGitPushTarget ?? await inspectGitPushTarget();
      const currentTarget = await inspectGitPushTarget();
      if (currentTarget.branch !== approvalTarget.branch ||
          currentTarget.remote !== approvalTarget.remote ||
          currentTarget.commitSha !== approvalTarget.commitSha) {
        throw new Error("Git branch, origin or commit changed after approval; push was rejected. Review and approve the new target.");
      }
      const approved = approvalGranted || await approval(issueNumber, task.taskId, task.operation,
        `Push exact commit ${approvalTarget.commitSha} from local branch ${approvalTarget.branch} to ${displayGitRemote(approvalTarget.remote)}. Force push is not used.`);
      if (!approved) throw new Error("Local user denied or did not approve the push.");
      const refspec = gitPushRefspec(approvalTarget.branch, approvalTarget.commitSha);
      const output = await runGit(["push", "--", approvalTarget.remote, refspec], 5 * 60_000);
      // A credential-bearing remote URL must never be echoed into a GitHub issue result.
      return { output: output.split(approvalTarget.remote).join(displayGitRemote(approvalTarget.remote)) };
    }
    default:
      throw new Error("Unsupported Mqaphi operation.");
  }
}

async function assertAssignmentEnvelopeUnchanged(issue: any, task: ReturnType<typeof parseTask>): Promise<void> {
  const liveIssue = await github<any>(`/repos/${repo}/issues/${issue.number}`);
  const liveTask = parseTask(liveIssue.body);
  if (assignmentPlanFingerprint(liveTask) !== assignmentPlanFingerprint(task)) {
    throw new Error("Assignment task envelope changed after polling; refusing to start or continue work from a stale approval.");
  }
}

async function assertAssignmentNotInvalidated(issue: any, task: ReturnType<typeof parseTask>): Promise<void> {
  const assignmentId = String(task.args.assignmentId ?? task.taskId);
  if (pendingInvalidations.has(assignmentId)) {
    throw new Error("A prerequisite rejection is being persisted; dependent execution is held at a safe step boundary.");
  }
  await assertAssignmentEnvelopeUnchanged(issue, task);
  const latest = await readAssignmentState(issue.number, task);
  if (!latest) throw new Error("Assignment durable state is missing; refusing to execute without a checkpoint.");
  if (latest.state !== "running") {
    throw new Error(`Assignment is no longer executable (current state: ${latest.state}); execution stopped at a safe step boundary.`);
  }
  if (latest.planSha256 !== assignmentPlanFingerprint(task)) {
    throw new Error("Assignment plan fingerprint changed; refusing to execute another step.");
  }
}

async function captureAssignmentGitEvidence(): Promise<{
  capturedAt: string;
  available: boolean;
  branch?: string;
  commitSha?: string;
  changedFiles?: string[];
  error?: string;
}> {
  try {
    const [branch, commitSha, tracked, untracked] = await Promise.all([
      runGit(["branch", "--show-current"]),
      runGit(["rev-parse", "HEAD"]),
      runGit(["diff", "--name-only", "-z", "HEAD", "--"]),
      runGit(["ls-files", "--others", "--exclude-standard", "-z"])
    ]);
    const changedFiles = [...new Set([...tracked.split("\0"), ...untracked.split("\0")].filter(Boolean))]
      .filter(file => {
        try { assertSafeRelativePath(file); return true; } catch { return false; }
      })
      .slice(0, 500)
      .sort();
    return {
      capturedAt: new Date().toISOString(),
      available: true,
      branch: branch.trim() || "(detached HEAD)",
      commitSha: commitSha.trim(),
      changedFiles
    };
  } catch (error) {
    return {
      capturedAt: new Date().toISOString(),
      available: false,
      error: error instanceof Error ? error.message.slice(0, 500) : "Git evidence could not be collected."
    };
  }
}

async function getAssignmentBaselineGitEvidence(
  issue: any,
  task: ReturnType<typeof parseTask>
): Promise<Awaited<ReturnType<typeof captureAssignmentGitEvidence>>> {
  const marker = `bridge-assignment-inventory-before:${task.taskId}`;
  const comments = await fetchAllIssueComments(issue.number);
  const existing = comments.find(comment =>
    isAuthorizedActor(comment.user?.login, allowedActor) && String(comment.body ?? "").includes(`<!-- ${marker} -->`)
  );
  if (existing) {
    const body = String(existing.body ?? "");
    const payloadStart = body.indexOf("Mqaphi result:");
    if (payloadStart < 0) throw new Error("Persisted pre-assignment workspace inventory is malformed; refusing to replace the baseline.");
    try {
      const parsed = JSON.parse(body.slice(payloadStart + "Mqaphi result:".length).trim()) as Awaited<ReturnType<typeof captureAssignmentGitEvidence>>;
      if (typeof parsed.capturedAt !== "string" || typeof parsed.available !== "boolean") {
        throw new Error("Pre-assignment inventory schema is invalid.");
      }
      return parsed;
    } catch (error) {
      throw new Error(`Persisted pre-assignment workspace inventory is invalid: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  const baseline = await captureAssignmentGitEvidence();
  await postComment(issue.number, marker, baseline);
  return baseline;
}

async function runAssignment(issue: any, task: ReturnType<typeof parseTask>, durable: DurableAssignment) {
  const objective = String(task.args.objective);
  const guidelines = task.args.guidelines as string[];
  const steps = task.args.steps as Array<{ id: string; instruction: string; operation: string; args: Record<string, unknown> }>;
  const completed: Array<{ id: string; operation: string; result: unknown }> = [];
  const startIndex = durable.nextStepIndex;
  const testPauseAfterCheckpoint = process.env.BRIDGE_TEST_MODE === "1" && Number.isSafeInteger(task.args.testPauseAfterCheckpoint)
    ? Number(task.args.testPauseAfterCheckpoint) : undefined;

  const expectedWorkspaceRoot = String(task.args.expectedWorkspaceRoot);
  const workspacePath = await assertTaskWorkspaceIdentity(task);
  const gitEvidenceBefore = await getAssignmentBaselineGitEvidence(issue, task);
  await postComment(issue.number, `bridge-assignment-started:${task.taskId}`, {
    status: "started", taskId: task.taskId, assignmentId: String(task.args.assignmentId ?? task.taskId), workspaceRoot: workspacePath,
    gitEvidenceBefore,
    assignmentRevision: task.args.assignmentRevision, checkpoint: startIndex, executionState: "running",
    objective, guidelines, totalSteps: steps.length,
    executionModel: "sequential; explicit instructions only; no autonomous step generation"
  });

  let failedStep: string | undefined;
  let failureMessage: string | undefined;
  const execution = await runCheckpointedSequentially(
    steps,
    startIndex,
    async (step, index) => {
      const verifiedWorkspace = await assertTaskWorkspaceIdentity(task);
      await assertAssignmentNotInvalidated(issue, task);
      await postComment(issue.number, `bridge-step-started:${task.taskId}:${step.id}`, {
        status: "started", taskId: task.taskId, assignmentId: String(task.args.assignmentId ?? task.taskId),
        workspaceRoot: verifiedWorkspace, assignmentRevision: task.args.assignmentRevision, checkpoint: index,
        executionState: "running", step: index + 1, totalSteps: steps.length,
        instruction: step.instruction, operation: step.operation
      });
      const childTask = {
        taskId: `${task.taskId}-${step.id}`.slice(0, 80),
        operation: step.operation,
        args: step.args
      } as ReturnType<typeof parseTask>;
      if (isMutating(childTask.operation)) {
        const restoreSnapshot = childTask.operation === "workspace.restore" && typeof childTask.args.backupId === "string"
          ? (await inspectWorkspaceBackup(workspace!, childTask.args.backupId)).metadata : undefined;
        const gitPushTarget = childTask.operation === "git.push" ? await inspectGitPushTarget() : undefined;
        const detail = restoreSnapshot
          ? `Restore ${restoreSnapshot.relativePath} from backup ${restoreSnapshot.backupId}; recorded SHA-256 ${restoreSnapshot.sha256}. The current file will first be preserved as a new safety backup.`
          : await approvalDetails(childTask, gitPushTarget);
        // The immutable, user-authored assignment envelope is the authorization
        // for routine, bounded engineering work inside the selected workspace.
        // Do not interrupt the user with per-file/per-command prompts. Keep
        // interactive approval for destructive backup restoration. A Git push
        // inside this immutable assignment is task-scoped, but remains restricted
        // to the exact locally allowlisted origin, a non-protected branch, and a
        // revalidated commit SHA; force-push is never used.
        const requiresInteractiveApproval = childTask.operation === "workspace.restore" ||
          (childTask.operation === "workspace.validate" && requiresInteractiveScriptApproval(childTask.args.script));
        const approved = requiresInteractiveApproval
          ? await approval(issue.number, childTask.taskId, childTask.operation,
              `Assignment step ${step.id}: ${step.instruction} ${detail} `)
          : true;
        if (!approved) throw new Error("Local user denied or did not approve the requested mutation.");
        // Approval is obtained before taking the mutation lane. Re-check invalidation
        // and persist the active-step boundary inside the lane so a queued rejection
        // cannot slip between approval and the side effect.
        return await withMutationLock(async () => {
          await assertTaskWorkspaceIdentity(task);
          await assertAssignmentNotInvalidated(issue, task);
          durable = transitionAssignment(durable, { state: "running", slotHeld: true, activeStepId: step.id });
          await persistAssignmentState(issue, durable);
          return await execute(issue.number, childTask, true, restoreSnapshot, gitPushTarget, expectedWorkspaceRoot);
        });
      }
      // Even read-only steps persist their active boundary under the same short
      // state lock, preventing a stale write from overwriting a concurrent rejection.
      await withMutationLock(async () => {
        await assertTaskWorkspaceIdentity(task);
        await assertAssignmentNotInvalidated(issue, task);
        durable = transitionAssignment(durable, { state: "running", slotHeld: true, activeStepId: step.id });
        await persistAssignmentState(issue, durable);
      });
      return await execute(issue.number, childTask, false, undefined, undefined, expectedWorkspaceRoot);
    },
    async (step, index, result) => {
      if (result && typeof result === "object" && "exitCode" in result && Number((result as { exitCode: unknown }).exitCode) !== 0) {
        throw new Error(`Validation step exited with code ${String((result as { exitCode: unknown }).exitCode)}.`);
      }
      await withMutationLock(async () => {
        // Revalidate after acquiring the checkpoint lock: a workspace switch
        // may arrive while this step waits behind another assignment's mutation.
        await assertTaskWorkspaceIdentity(task);
        const latest = await readAssignmentState(issue.number, task);
        if (latest) durable = latest;
        const checkpointed = checkpointAssignmentStep(durable, step.id, index + 1);
        // Advance the in-memory checkpoint only after durable persistence succeeds.
        // The helper preserves invalidation if Lead Engineer rejection won the lock.
        await persistAssignmentState(issue, checkpointed);
        durable = checkpointed;
        if (testPauseAfterCheckpoint === index + 1) {
          durable = transitionAssignment(durable, { state: "paused-at-checkpoint", slotHeld: true, pausedAtCheckpoint: index + 1, activeStepId: undefined });
          await persistAssignmentState(issue, durable);
          throw new Error("MQAPHI_TEST_PAUSED_AT_DURABLE_CHECKPOINT");
        }
      });
      completed.push({ id: step.id, operation: step.operation, result });
      try {
        await postComment(issue.number, `bridge-step-result:${task.taskId}:${step.id}`, {
          ok: true, taskId: task.taskId, assignmentId: String(task.args.assignmentId ?? task.taskId), workspaceRoot: workspacePath,
        assignmentRevision: task.args.assignmentRevision, checkpoint: index + 1, executionState: "step-completed",
        step: index + 1, totalSteps: steps.length, operation: step.operation, result
        });
      } catch (error) {
        // Progress comments are informational; the durable checkpoint is authoritative.
        console.error(`Could not post success result for assignment step ${step.id}: ${error instanceof Error ? error.message : "unknown"}`);
      }
    },
    async (step, index, error) => {
      if (durable.state === "paused-at-checkpoint") return;
      failureMessage = error instanceof Error ? error.message : "Unknown step failure.";
      failedStep = step.id;
      await withMutationLock(async () => {
        const latest = await readAssignmentState(issue.number, task);
        if (latest?.state === "invalidated-dependency-review" || latest?.state === "cancelled") durable = latest;
        else {
          const rejectedBeforeFirstOperation =
            /^M0\/A0 execution gate blocked:/.test(failureMessage!) &&
            durable.nextStepIndex === 0 && durable.completedStepIds.length === 0;
          durable = transitionAssignment(durable, {
            state: "failed-awaiting-resolution",
            slotHeld: !rejectedBeforeFirstOperation,
            activeStepId: undefined,
            failedStepId: rejectedBeforeFirstOperation ? undefined : step.id,
            error: failureMessage!.slice(0, 3000)
          });
          await persistAssignmentState(issue, durable);
        }
      });
      await postComment(issue.number, `bridge-step-result:${task.taskId}:${step.id}`, {
        ok: false, taskId: task.taskId, assignmentId: String(task.args.assignmentId ?? task.taskId), workspaceRoot: workspacePath,
        assignmentRevision: task.args.assignmentRevision, checkpoint: index, executionState: "step-failed",
        step: index + 1, totalSteps: steps.length, operation: step.operation, error: failureMessage
      });
    }
  );
  const failedIndex = execution.failedIndex;
  if (durable.state === "paused-at-checkpoint") {
    return { status: "paused", objective, totalSteps: steps.length, completedSteps: durable.completedStepIds.length,
      checkpoint: durable.nextStepIndex, pausedAtCheckpoint: durable.pausedAtCheckpoint,
      instruction: "Test pause is durable. Restart the VS Code extension/agent, inspect the workspace, then explicitly resolve this assignment to resume or cancel." };
  }
  if (failedIndex >= 0) {
    return {
      status: "failed", objective, totalSteps: steps.length, completedSteps: durable.completedStepIds.length,
      failedStep, error: failureMessage, completed
    };
  }

  // Serialize the final lifecycle check and report with rejection propagation.
  // Without holding the lock, rejection could land after the check but before the
  // success report, producing a misleading completed report for invalidated work.
  return await withMutationLock(async () => {
    await assertAssignmentNotInvalidated(issue, task);
    const gitEvidenceAfter = await captureAssignmentGitEvidence();
    const beforePaths = new Set(gitEvidenceBefore.changedFiles ?? []);
    const afterPaths = new Set(gitEvidenceAfter.changedFiles ?? []);
    const gitEvidence = {
      before: gitEvidenceBefore,
      after: gitEvidenceAfter,
      comparisonAvailable: gitEvidenceBefore.available && gitEvidenceAfter.available,
      newlyChangedPaths: gitEvidenceAfter.available
        ? [...afterPaths].filter(file => !beforePaths.has(file)).sort()
        : [],
      pathsNoLongerChanged: gitEvidenceBefore.available && gitEvidenceAfter.available
        ? [...beforePaths].filter(file => !afterPaths.has(file)).sort()
        : []
    };
    const report = {
      status: "completed", taskId: task.taskId, assignmentId: String(task.args.assignmentId ?? task.taskId),
      workspaceRoot: await assertTaskWorkspaceIdentity(task), assignmentRevision: task.args.assignmentRevision,
      operation: "assignment.execute", checkpoint: durable.nextStepIndex, executionState: "agent-succeeded-awaiting-review",
      evidenceVersion: 1, planSha256: durable.planSha256,
      completedStepIds: durable.completedStepIds,
      gitEvidence,
      validationEvidence: completed
        .filter(item => item.operation === "workspace.validate")
        .map(item => ({ stepId: item.id, result: item.result })),
      objective, totalSteps: steps.length, completedSteps: durable.completedStepIds.length,
      guidelinesApplied: guidelines, completed
    };
    await postComment(issue.number, `bridge-assignment-report:${task.taskId}`, report);
    return report;
  });
}

const maxConcurrentTasks = Math.min(3, Math.max(1, Number(process.env.BRIDGE_MAX_CONCURRENT_TASKS || 3)));
const maxConcurrentAssignments = Math.min(3, Math.max(1, Number(process.env.BRIDGE_MAX_CONCURRENT_ASSIGNMENTS || 3)));
const activeTasks = new Map<number, Promise<void>>();
const assignmentSlots = new AssignmentSlots(maxConcurrentAssignments);
const assignmentReleases = new Map<number, () => void>();
const mutationLock = new MutationLock();
const pendingInvalidations = new PendingInvalidations();

function isMutating(operation: string): boolean {
  return operation === "workspace.validate" || operation === "workspace.install" || operation === "workspace.create" || operation === "workspace.write" ||
    operation === "workspace.restore" || operation === "git.create_branch" || operation === "git.commit" || operation === "git.push";
}

function requiresInteractiveScriptApproval(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return /(^|[:._-])(deploy|deployment|publish|release|migrate|migration|dbreset|resetdb|drop|truncate|wipe|destroy)([:._-]|$)/i.test(value);
}

function approvalContentSummary(value: unknown): string {
  const content = typeof value === "string" ? value : "";
  const bytes = Buffer.from(content, "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const preview = content.slice(0, 1_000);
  return `New content: ${bytes.byteLength} UTF-8 bytes; SHA-256 ${sha256}. Preview:\n${preview}${content.length > preview.length ? "\n[preview truncated]" : ""}`;
}

async function approvalDetails(task: ReturnType<typeof parseTask>, gitPushTarget?: GitPushTarget): Promise<string> {
  const a = task.args;
  switch (task.operation) {
    case "workspace.install":
      return "Run npm install --no-audit --no-fund in the selected workspace. This may update package-lock.json and node_modules and may execute package lifecycle scripts.";
    case "workspace.validate":
      return `Run npm run ${String(a.script)} in the selected workspace. Project scripts execute local code.`;
    case "workspace.create":
      return `Create new workspace file ${String(a.path)}; existing files will never be overwritten. ${approvalContentSummary(a.content)}`;
    case "workspace.write":
      return `Replace existing workspace file ${String(a.path)} only if its current SHA-256 is ${String(a.expectedSha256)}. ${approvalContentSummary(a.content)}`;
    case "workspace.restore": {
      if (typeof a.backupId !== "string") throw new Error("backupId is required.");
      const inspected = await inspectWorkspaceBackup(workspace!, a.backupId);
      return `Restore ${inspected.metadata.relativePath} from backup ${a.backupId}; recorded SHA-256 ${inspected.metadata.sha256}. The current file will first be preserved as a new safety backup.`;
    }
    case "git.create_branch":
      return `Create local Git branch ${String(a.name)}.`;
    case "git.commit":
      return `Stage selected paths ${Array.isArray(a.paths) ? a.paths.join(", ") : "(invalid paths)"} and create commit: ${String(a.message)}`;
    case "git.push": {
      const target = gitPushTarget ?? await inspectGitPushTarget();
      return `Push exact commit ${target.commitSha} from local branch ${target.branch} to ${displayGitRemote(target.remote)}. The exact origin allowlist is configured locally; force push is not used.`;
    }
    default:
      return `Approve mailbox operation ${task.operation}.`;
  }
}

async function withMutationLock<T>(work: () => Promise<T>): Promise<T> { return mutationLock.run(work); }

async function assertArveloWorkspaceGate(): Promise<void> {
  try {
    await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: workspace!, windowsHide: true, timeout: 10_000, maxBuffer: 32 * 1024
    });
  } catch {
    if (process.env.BRIDGE_ARVELO_GATE_REQUIRED === "1") {
      throw new Error("M0/A0 execution gate blocked: the accepted Arvelo workspace is no longer a verifiable Git repository.");
    }
    return; // An unrelated non-Git workspace cannot be an Arvelo repository.
  }
  // A Git workspace without a readable origin is ambiguous. Fail closed rather
  // than assuming it is unrelated to Arvelo.
  let origin: string;
  try {
    origin = (await execFileAsync("git", ["remote", "get-url", "origin"], {
      cwd: workspace!, windowsHide: true, timeout: 10_000, maxBuffer: 32 * 1024
    })).stdout.trim();
  } catch {
    if (process.env.BRIDGE_ARVELO_GATE_REQUIRED === "1") {
      throw new Error("M0/A0 execution gate blocked: Git origin is missing; repository identity cannot be established.");
    }
    return;
  }
  if (!origin) {
    if (process.env.BRIDGE_ARVELO_GATE_REQUIRED === "1") {
      throw new Error("M0/A0 execution gate blocked: Git origin is missing; repository identity cannot be established.");
    }
    return;
  }
  const actualRoot = await realpath(workspace!);
  const rejection = arveloGateRejection({
    origin,
    accepted: process.env.BRIDGE_ARVELO_GATE_ACCEPTED === "1",
    required: process.env.BRIDGE_ARVELO_GATE_REQUIRED === "1",
    ...(process.env.BRIDGE_ARVELO_GATE_WORKSPACE_ROOT
      ? { acceptedWorkspaceRoot: process.env.BRIDGE_ARVELO_GATE_WORKSPACE_ROOT }
      : {}),
    actualWorkspaceRoot: actualRoot,
    platform: process.platform
  });
  if (rejection) throw new Error(rejection);
}

async function processIssue(issue: any): Promise<void> {
  let task: ReturnType<typeof parseTask> | undefined;
  let envelopeValidated = false;
  let durable: DurableAssignment | undefined;
  let isResuming = false;
  try {
    task = parseTask(issue.body);
    envelopeValidated = true;
    if (task.operation === "assignment.execute") {
      durable = await ensureAssignmentState(issue, task);
      // Establish durable identity before the project-specific gate can reject,
      // so a pre-operation rejection is persisted and reported with evidence.
      await assertArveloWorkspaceGate();
      try {
        await assertTaskWorkspaceIdentity(task);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Workspace identity validation failed.";
        // A mismatch before the first operation is a safe, expected rejection.
        // Preserve the durable record but do not reserve a worker slot.
        if (durable.state === "queued" && durable.nextStepIndex === 0 &&
            durable.completedStepIds.length === 0 && !durable.activeStepId) {
          durable = transitionAssignment(durable, {
            state: "failed-awaiting-resolution",
            slotHeld: false,
            activeStepId: undefined,
            error: `Pre-execution workspace identity rejection: ${reason}`.slice(0, 3000)
          });
          await persistAssignmentState(issue, durable);
        }
        throw error;
      }
      isResuming = durable.state === "reopened-ready-to-resume";
      if (durable.state === "paused-at-checkpoint") return;
      if (durable.state === "failed-awaiting-resolution" || durable.state === "invalidated-dependency-review" || durable.state === "cancelled") {
        const priorComments = await github<any[]>(`/repos/${repo}/issues/${issue.number}/comments`);
        if (!priorComments.some(comment => String(comment.body).includes(`<!-- bridge-result:${task!.taskId} -->`))) {
          await postComment(issue.number, `bridge-result:${task.taskId}`, {
            ok: false, taskId: task.taskId, assignmentId: String(task.args.assignmentId ?? task.taskId),
            durableAssignmentId: durable.assignmentId, durableTaskId: durable.taskId,
            workspaceRoot: workspace ? await realpath(workspace).catch(() => workspace) : undefined,
            expectedWorkspaceRoot: task.args.expectedWorkspaceRoot,
            assignmentRevision: task.args.assignmentRevision, operation: task.operation,
            executionState: durable.state, checkpoint: durable.nextStepIndex,
            failedStepId: durable.failedStepId, error: durable.error ?? `Assignment is ${durable.state}; no execution was started.`
          });
        }
        return;
      }
      if (durable.state === "agent-succeeded-awaiting-review" || durable.state === "lead-engineer-accepted") return;
      const assignmentSteps = task.args.steps as Array<{ id: string; operation: string; args: Record<string, unknown> }>;
      await assertTaskWorkspaceIdentity(task);
      await preflightAssignmentWorkspace(workspace!, assignmentSteps.slice(durable.nextStepIndex));
      await withMutationLock(async () => {
        await assertTaskWorkspaceIdentity(task!);
        await assertAssignmentEnvelopeUnchanged(issue, task!);
        const latest = await readAssignmentState(issue.number, task!);
        if (!latest) throw new Error("Assignment durable state disappeared before execution.");
        if (latest.planSha256 !== assignmentPlanFingerprint(task!)) throw new Error("Assignment plan changed before execution; refusing to start.");
        if (latest.state !== "queued" && latest.state !== "reopened-ready-to-resume") {
          durable = latest;
          throw new Error(`Assignment is no longer eligible to start (current state: ${latest.state}).`);
        }
        durable = transitionAssignment(latest, { state: "running", slotHeld: true, startedAt: latest.startedAt ?? new Date().toISOString() });
        await persistAssignmentState(issue, durable);
      });
    } else {
      await assertArveloWorkspaceGate();
    }
    const comments = await github<any[]>(`/repos/${repo}/issues/${issue.number}/comments`);
    if (comments.some(c => String(c.body).includes(`<!-- bridge-result:${task!.taskId} -->`)) && !(task.operation === "assignment.execute" && isResuming)) {
      await updateLabels(issue, "complete");
      return;
    }
    if (comments.some(c => String(c.body).includes(`<!-- bridge-started:${task!.taskId} -->`)) && !(task.operation === "assignment.execute" && isResuming)) {
      await postComment(issue.number, `bridge-result:${task.taskId}`, { ok: false, taskId: task.taskId, error: "Previous execution was interrupted. Check workspace state and submit a new task if needed." });
      await updateLabels(issue, "failed");
      return;
    }
    await postComment(issue.number, `bridge-started:${task.taskId}`, { status: "started", operation: task.operation });
    const executeTask: () => Promise<unknown> = async () => {
      if (task!.operation === "assignment.execute") return await runAssignment(issue, task!, durable!);
      if (isMutating(task!.operation)) {
        // Never hold the global mutation lane while waiting for human approval.
        const restoreSnapshot = task!.operation === "workspace.restore" && typeof task!.args.backupId === "string"
          ? (await inspectWorkspaceBackup(workspace!, task!.args.backupId)).metadata : undefined;
        const gitPushTarget = task!.operation === "git.push" ? await inspectGitPushTarget() : undefined;
        const details = restoreSnapshot
          ? `Restore ${restoreSnapshot.relativePath} from backup ${restoreSnapshot.backupId}; recorded SHA-256 ${restoreSnapshot.sha256}. The current file will first be preserved as a new safety backup.`
          : await approvalDetails(task!, gitPushTarget);
        const approved = await approval(issue.number, task!.taskId, task!.operation, details);
        if (!approved) throw new Error("Local user denied or did not approve the requested mutation.");
        return await withMutationLock(() => execute(issue.number, task!, true, restoreSnapshot, gitPushTarget));
      }
      return await execute(issue.number, task!);
    };
    const result: unknown = await executeTask();
    let assignmentFailed = task.operation === "assignment.execute" && (result as { status?: string }).status !== "completed";
    if (task.operation === "assignment.execute" && durable) {
      await withMutationLock(async () => {
        await assertAssignmentEnvelopeUnchanged(issue, task!);
        durable = await readAssignmentState(issue.number, task!) ?? durable;
        if (durable!.state === "running") {
          durable = transitionAssignment(durable!, assignmentFailed
            ? { state: "failed-awaiting-resolution", slotHeld: true, error: JSON.stringify(result).slice(0, 3000) }
            : { state: "agent-succeeded-awaiting-review", slotHeld: false, nextStepIndex: (task!.args.steps as unknown[]).length });
          await persistAssignmentState(issue, durable!);
        } else {
          // A concurrent integrity failure or Lead Engineer invalidation is authoritative;
          // never convert it into agent success after the executor returns.
          assignmentFailed = true;
        }
        // Keep the externally visible terminal result in the same lifecycle lane
        // as the durable terminal transition. A rejection cannot land between
        // state persistence and a stale success result comment.
        await postComment(issue.number, `bridge-result:${task!.taskId}`, {
          ok: !assignmentFailed, taskId: task!.taskId, assignmentId: String(task!.args.assignmentId ?? task!.taskId),
          workspaceRoot: (result as { workspaceRoot?: string }).workspaceRoot ?? await assertTaskWorkspaceIdentity(task!), assignmentRevision: task!.args.assignmentRevision,
          executionState: durable!.state, checkpoint: durable!.nextStepIndex, operation: task!.operation, result
        });
      });
    } else {
      await postComment(issue.number, `bridge-result:${task.taskId}`, {
        ok: !assignmentFailed, taskId: task.taskId, operation: task.operation,
        workspaceRoot: workspace ? await realpath(workspace).catch(() => workspace) : undefined,
        executionState: assignmentFailed ? "failed" : "completed", checkpoint: null, result
      });
    }
    if (task.operation !== "assignment.execute") await updateLabels(issue, assignmentFailed ? "failed" : "complete");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown task failure.";
    if (task?.operation === "assignment.execute" && durable) {
      try {
        await withMutationLock(async () => {
          durable = await readAssignmentState(issue.number, task!) ?? durable;
          if (durable!.state === "invalidated-dependency-review" || durable!.state === "cancelled" ||
              durable!.state === "lead-engineer-accepted" || durable!.state === "agent-succeeded-awaiting-review" ||
              durable!.state === "failed-awaiting-resolution") return;
          const rejectedBeforeFirstOperation =
            /^M0\/A0 execution gate blocked:/.test(message) &&
            durable!.nextStepIndex === 0 && durable!.completedStepIds.length === 0;
          durable = transitionAssignment(durable!, {
            state: "failed-awaiting-resolution",
            slotHeld: !rejectedBeforeFirstOperation,
            activeStepId: undefined,
            ...(rejectedBeforeFirstOperation ? {} : { failedStepId: durable!.activeStepId }),
            error: message.slice(0, 3000)
          });
          await persistAssignmentState(issue, durable!);
        });
      }
      catch (stateError) { console.error(`Could not persist failure state for issue #${issue.number}: ${stateError instanceof Error ? stateError.message : "unknown"}`); }
    }
    const workspacePreflightRejection = durable?.error?.startsWith("Pre-execution workspace identity rejection:") === true;
    const arveloGatePreflightRejection =
      message.startsWith("M0/A0 execution gate blocked:") &&
      (!durable || (durable.nextStepIndex === 0 && durable.completedStepIds.length === 0 && !durable.slotHeld));
    const expectedRejection = !envelopeValidated || workspacePreflightRejection || arveloGatePreflightRejection;
    try {
      await postComment(issue.number, `bridge-result:${task?.taskId ?? issue.number}`, {
        ok: false, taskId: task?.taskId, assignmentId: task?.operation === "assignment.execute" ? String(task.args.assignmentId ?? task.taskId) : undefined,
        workspaceRoot: workspace ? await realpath(workspace).catch(() => workspace) : undefined,
        expectedWorkspaceRoot: task?.operation === "assignment.execute" ? task.args.expectedWorkspaceRoot : undefined,
        assignmentRevision: task?.operation === "assignment.execute" ? task.args.assignmentRevision : undefined,
        executionState: expectedRejection ? "expected-rejection" : durable?.state ?? "rejected-before-execution", checkpoint: durable?.nextStepIndex ?? 0,
        outcome: expectedRejection ? "expected-rejection" : "failure",
        phase: workspacePreflightRejection ? "workspace-identity-preflight" :
          arveloGatePreflightRejection ? "arvelo-m0-a0-preflight" : task ? "execution" : "envelope-validation",
        operation: task?.operation, error: workspacePreflightRejection || arveloGatePreflightRejection ? durable!.error : message
      });
      await updateLabels(issue, expectedRejection ? "rejected" : "failed");
    } catch (reportError) {
      console.error(`Could not report issue #${issue.number}: ${reportError instanceof Error ? reportError.message : "unknown reporting error"}`);
      processed.delete(issue.number);
    }
  }
}

async function reportTerminalAssignmentState(issue: any, task: ReturnType<typeof parseTask>, record: DurableAssignment): Promise<void> {
  const successful = record.state === "agent-succeeded-awaiting-review" || record.state === "lead-engineer-accepted";
  const failed = record.state === "failed-awaiting-resolution" ||
    record.state === "invalidated-dependency-review" || record.state === "cancelled";
  if (!successful && !failed) return;
  const comments = await fetchAllIssueComments(issue.number);
  if (comments.some(comment => String(comment.body).includes(`<!-- bridge-result:${task.taskId} -->`))) return;
  let report: unknown;
  if (successful) {
    const marker = `<!-- bridge-assignment-report:${task.taskId} -->`;
    const saved = comments.find(comment => String(comment.body).includes(marker));
    if (saved) {
      const body = String(saved.body);
      const start = body.indexOf("Mqaphi result:");
      if (start >= 0) {
        try { report = JSON.parse(body.slice(start + "Mqaphi result:".length).trim()); }
        catch { throw new Error("Persisted terminal assignment report is malformed; refusing to publish reconstructed success."); }
      }
    }
    if (!report) throw new Error("Successful durable assignment has no persisted completion report; refusing to invent success evidence.");
  }
  const workspaceRoot = workspace ? await realpath(workspace).catch(() => workspace) : undefined;
  await postComment(issue.number, `bridge-result:${task.taskId}`, {
    ok: successful,
    taskId: task.taskId,
    assignmentId: String(task.args.assignmentId ?? task.taskId),
    durableAssignmentId: record.assignmentId,
    durableTaskId: record.taskId,
    workspaceRoot,
    expectedWorkspaceRoot: task.args.expectedWorkspaceRoot,
    assignmentRevision: task.args.assignmentRevision,
    operation: task.operation,
    executionState: record.state,
    checkpoint: record.nextStepIndex,
    ...(successful ? { result: report } : {
      failedStepId: record.failedStepId,
      outcome: record.error?.startsWith("Pre-execution workspace identity rejection:")
        ? "expected-rejection" : "failure",
      phase: record.error?.startsWith("Pre-execution workspace identity rejection:")
        ? "workspace-identity-preflight" : "execution",
      error: record.error ?? `Assignment is ${record.state}; no execution was started.`
    })
  });
}

/**
 * Reconcile the narrow crash window where the complete evidence report was
 * durably posted but the terminal lifecycle record was not. A report is
 * promotable only when every immutable identity/checkpoint field matches the
 * current envelope and durable state. Anything ambiguous remains held.
 */
async function reconcileCompletionReport(
  issue: any,
  task: ReturnType<typeof parseTask>,
  record: DurableAssignment
): Promise<DurableAssignment> {
  if (record.state !== "running" || record.activeStepId !== undefined ||
      record.nextStepIndex !== (task.args.steps as unknown[]).length) return record;
  const comments = await fetchAllIssueComments(issue.number);
  const marker = `<!-- bridge-assignment-report:${task.taskId} -->`;
  const saved = comments.find(comment =>
    isAuthorizedActor(comment.user?.login, allowedActor) && String(comment.body ?? "").includes(marker)
  );
  if (!saved) return record;
  const body = String(saved.body ?? "");
  const payloadStart = body.indexOf("Mqaphi result:");
  if (payloadStart < 0) return record;
  let report: any;
  try { report = JSON.parse(body.slice(payloadStart + "Mqaphi result:".length).trim()); }
  catch { return record; }
  const expectedRoot = await assertTaskWorkspaceIdentity(task);
  const stepIds = (task.args.steps as Array<{ id: string }>).map(step => step.id);
  const identityMatches =
    report?.status === "completed" &&
    report?.taskId === task.taskId &&
    report?.assignmentId === record.assignmentId &&
    report?.workspaceRoot === expectedRoot &&
    report?.assignmentRevision === task.args.assignmentRevision &&
    report?.operation === "assignment.execute" &&
    report?.executionState === "agent-succeeded-awaiting-review" &&
    report?.checkpoint === stepIds.length &&
    report?.evidenceVersion === 1 &&
    report?.planSha256 === assignmentPlanFingerprint(task) &&
    Array.isArray(report?.completedStepIds) &&
    JSON.stringify(report.completedStepIds) === JSON.stringify(stepIds) &&
    record.planSha256 === assignmentPlanFingerprint(task) &&
    JSON.stringify(record.completedStepIds) === JSON.stringify(stepIds);
  if (!identityMatches) {
    console.error(`Completion report for assignment ${record.assignmentId} did not match its durable checkpoint; recovery remains held.`);
    return record;
  }
  // exactOptionalPropertyTypes forbids assigning undefined to optional
  // fields. Remove stale in-flight/failure metadata before validating the
  // recovered terminal record.
  const completionBase: DurableAssignment = { ...record };
  delete completionBase.activeStepId;
  delete completionBase.failedStepId;
  delete completionBase.error;
  const promoted = transitionAssignment(completionBase, {
    state: "agent-succeeded-awaiting-review",
    slotHeld: false,
    nextStepIndex: stepIds.length
  });
  await persistAssignmentState(issue, promoted);
  return promoted;
}

async function publishDashboardSnapshot(records: readonly DurableAssignment[], issues: readonly any[]): Promise<void> {
  const assignments = records.map(record => {
    const issue = issues.find(item => item.number === record.issueNumber);
    let steps: Array<{ id: string; operation: string }> = [];
    try {
      const task = issue ? parseTask(issue.body) : undefined;
      if (task?.operation === "assignment.execute") {
        steps = (task.args.steps as Array<{ id: string; operation: string }>).map(step => ({
          id: step.id,
          operation: step.operation
        }));
      }
    } catch { /* Keep the snapshot useful even when an issue envelope is invalid. */ }
    const elapsedMs = record.startedAt && record.state === "running"
      ? Math.max(0, Date.now() - Date.parse(record.startedAt))
      : undefined;
    return {
      assignmentId: record.assignmentId,
      issueNumber: record.issueNumber,
      state: record.state,
      checkpoint: record.nextStepIndex,
      totalSteps: steps.length,
      currentStepId: steps[record.nextStepIndex]?.id,
      completedStepIds: record.completedStepIds,
      dependsOn: record.dependsOn,
      slotHeld: record.slotHeld === true,
      startedAt: record.startedAt,
      lastActivityAt: record.updatedAt,
      elapsedMs,
      validationStepIds: steps.filter(step => step.operation === "workspace.validate").map(step => step.id),
      failedStepId: record.failedStepId,
      error: record.error?.slice(0, 500),
      failureDiagnosis: classifyAssignmentFailure(record.error)
    };
  });
  let workspaceRoot: string | undefined;
  try { workspaceRoot = await realpath(workspace!); } catch { /* Display unavailable workspace identity. */ }
  let gitBranch: string | undefined;
  let workspaceFilesChanged: string[] = [];
  try {
    const [branch, tracked, untracked] = await Promise.all([
      runGit(["branch", "--show-current"], 2_500),
      runGit(["diff", "--name-only", "-z", "HEAD", "--"], 2_500),
      runGit(["ls-files", "--others", "--exclude-standard", "-z"], 2_500)
    ]);
    gitBranch = branch.trim() || "(detached HEAD)";
    workspaceFilesChanged = [...new Set([...tracked.split("\0"), ...untracked.split("\0")].filter(Boolean))]
      .filter(file => {
        try { assertSafeRelativePath(file); return true; } catch { return false; }
      })
      .slice(0, 100)
      .sort();
  } catch { /* A non-Git workspace still receives assignment status. */ }
  process.stdout.write(JSON.stringify({
    type: "dashboard_snapshot",
    recordedAt: new Date().toISOString(),
    workspaceRoot: workspaceRoot ?? null,
    gitBranch: gitBranch ?? null,
    workspaceFilesChanged,
    maxSlots: maxConcurrentAssignments,
    occupiedSlots: countOccupiedSlots(records),
    pendingApprovals: pendingApprovals.size,
    isolation: getIsolationReadiness(),
    assignments
  }) + "\n");
}

async function poll() {
  const issues: any[] = [];
  for (let page = 1; page <= 100; page++) {
    const response = await fetch(`${API}/repos/${repo}/issues?state=open&labels=bridge-task&per_page=100&page=${page}`, {
      headers: apiHeaders(), signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`Mailbox poll failed on page ${page}: HTTP ${response.status} ${(await response.text()).slice(0, 500)}`);
    const batch = await response.json() as any[];
    issues.push(...batch);
    if (batch.length < 100) break;
    if (page === 100) throw new Error("Mailbox exceeds the 10,000-issue diagnostics limit; refusing to publish incomplete lifecycle counts.");
  }
  // Reconcile labels from already-authorized durable records without treating
  // an untrusted issue's task body as executable or reading arbitrary histories.
  await reconcileTrustedLabelsForUntrustedIssues(issues);
  // Untrusted issue authors must be excluded before parsing assignment envelopes
  // or reading their comment histories. Otherwise arbitrary contributors can
  // force serial GitHub API reads and create durable mailbox state.
  const assignmentIssues = issues.filter(issue => !issue.pull_request && isAuthorizedActor(issue.user?.login, allowedActor));
  const durableRecords: DurableAssignment[] = [];
  for (const issue of assignmentIssues) {
    try {
      const parsed = parseTask(issue.body);
      if (parsed.operation !== "assignment.execute") continue;
      let state = await ensureAssignmentState(issue, parsed);
      // Revalidate the assigned root before scheduling, including after a process
      // restart. A stale or unavailable workspace must become a held failure,
      // never an eligible task that can be resumed in another folder.
      if (state.state === "queued" || state.state === "running" || state.state === "paused-at-checkpoint" || state.state === "reopened-ready-to-resume") {
        try {
          await assertTaskWorkspaceIdentity(parsed);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Workspace identity validation failed.";
          // A workspace mismatch detected before the first step is an expected
          // pre-execution rejection: no operation ran and no worker slot is held.
          const preExecution = state.state === "queued" && state.nextStepIndex === 0 &&
            state.completedStepIds.length === 0 && !state.activeStepId;
          const invalidated = preExecution
            ? transitionAssignment(state, {
                state: "failed-awaiting-resolution",
                slotHeld: false,
                activeStepId: undefined,
                error: `Pre-execution workspace identity rejection: ${reason}`.slice(0, 3000)
              })
            : markAssignmentIntegrityFailure(state, reason);
          if (invalidated !== state) {
            state = invalidated;
            await persistAssignmentState(issue, state);
          }
        }
      }
      // A fully checkpointed assignment with a matching durable report may
      // have crashed between report publication and terminal-state persistence.
      // Reconcile only that exact, verifiable window; all other in-flight work
      // remains a held failure and is never replayed automatically.
      if (state.state === "running" && !activeTasks.has(issue.number)) {
        state = await reconcileCompletionReport(issue, parsed, state);
        if (state.state === "running") {
          state = recoverInterruptedAssignment(state);
          await persistAssignmentState(issue, state);
        }
      }
      durableRecords.push(state);
    } catch (error) { console.error(`Could not reconstruct assignment #${issue.number}: ${error instanceof Error ? error.message : "invalid"}`); }
  }
  validateAssignmentCollection(durableRecords);
  let currentRecords = await applyLeadEngineerCommands(assignmentIssues, durableRecords);
  const stateCounts: Record<string, number> = {};
  for (const record of currentRecords) stateCounts[record.state] = (stateCounts[record.state] ?? 0) + 1;
  mailboxDiagnosticsSnapshot = {
    available: true,
    capturedAt: new Date().toISOString(),
    repository: repo,
    mailboxIssueCount: issues.length,
    totalAssignments: currentRecords.length,
    stateCounts,
    maxSlots: maxConcurrentAssignments,
    occupiedSlots: countOccupiedSlots(currentRecords),
    availableSlots: Math.max(0, maxConcurrentAssignments - countOccupiedSlots(currentRecords)),
    assignments: currentRecords.map(record => ({
      assignmentId: record.assignmentId, issueNumber: record.issueNumber, taskId: record.taskId,
      state: record.state, checkpoint: record.nextStepIndex, slotHeld: record.slotHeld === true,
      dependsOn: record.dependsOn
    }))
  };
  // Durable comments are authoritative. Reconcile convenience labels on every poll,
  // including after restart or a partially successful GitHub state write.
  for (const record of currentRecords) {
    const issue = assignmentIssues.find(item => item.number === record.issueNumber);
    if (!issue) continue;
    const expectedLabel = record.state === "running" ? "bridge-running" :
      record.state === "failed-awaiting-resolution" ? "bridge-failed" :
      record.state === "agent-succeeded-awaiting-review" ? "bridge-review" :
      record.state === "lead-engineer-accepted" || record.state === "cancelled" ? "bridge-complete" :
      record.state === "invalidated-dependency-review" ? "bridge-invalidated" :
      record.state === "blocked" ? "bridge-blocked" : undefined;
    const lifecycleLabels = ["bridge-complete","bridge-failed","bridge-running","bridge-review","bridge-blocked","bridge-invalidated","bridge-rejected"];
    const actual = (issue.labels ?? []).map((label: any) => typeof label === "string" ? label : label.name);
    if ((expectedLabel ? !actual.includes(expectedLabel) : lifecycleLabels.some(name => actual.includes(name))) ||
        actual.some((name: string) => lifecycleLabels.includes(name) && name !== expectedLabel)) {
      try { await updateLabels(issue, record.state === "running" ? "running" : record.state === "failed-awaiting-resolution" ? "failed" : record.state === "agent-succeeded-awaiting-review" ? "review" : record.state === "lead-engineer-accepted" || record.state === "cancelled" ? "complete" : record.state === "invalidated-dependency-review" ? "invalidated" : record.state === "blocked" ? "blocked" : "queued"); }
      catch (error) { console.error(`Lifecycle label reconciliation failed for ${record.assignmentId}: ${error instanceof Error ? error.message : "unknown"}`); }
    }
  }
  await publishDashboardSnapshot(currentRecords, assignmentIssues);
  // Report held assignments only after applying any already-posted Lead Engineer
  // resolution. This avoids publishing a stale failure result immediately before
  // the same poll reopens that assignment for a safe, explicit resume.
  for (const record of currentRecords) {
    if (record.state !== "failed-awaiting-resolution" &&
        record.state !== "invalidated-dependency-review" &&
        record.state !== "cancelled" &&
        record.state !== "agent-succeeded-awaiting-review" &&
        record.state !== "lead-engineer-accepted") continue;
    const issue = assignmentIssues.find(item => item.number === record.issueNumber);
    if (!issue) continue;
    try {
      const task = parseTask(issue.body);
      await reportTerminalAssignmentState(issue, task, record);
    } catch (error) {
      console.error(`Could not report held assignment ${record.assignmentId}: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }
  const occupied = countOccupiedSlots(currentRecords);
  const available = Math.max(0, maxConcurrentAssignments - occupied);
  const eligible = new Set<string>();
  const graph = currentRecords.map(r => ({ id: r.assignmentId, dependsOn: r.dependsOn, state: r.state === "cancelled" ? "invalidated-dependency-review" as const : r.state as any }));
  const { selectEligibleAssignments } = await import("./assignment-scheduler.js");
  for (const selected of selectEligibleAssignments(graph, Math.min(3, available))) eligible.add(selected.id);
  for (const issue of issues) {
    if (stopping) break;
    if (issue.pull_request || !isAuthorizedActor(issue.user?.login, allowedActor) ||
        processed.has(issue.number) || activeTasks.has(issue.number)) continue;
    let isAssignment = false;
    try { isAssignment = parseTask(issue.body).operation === "assignment.execute"; }
    catch { /* Invalid tasks are still picked up and reported as failures. */ }
    if (isAssignment && !eligible.has(String(parseTask(issue.body).args.assignmentId ?? parseTask(issue.body).taskId))) {
      const assignmentId = String(parseTask(issue.body).args.assignmentId ?? parseTask(issue.body).taskId);
      const record = currentRecords.find(item => item.assignmentId === assignmentId);
      if (record?.state === "queued" && record.dependsOn.length > 0 &&
          !issue.labels?.some((label: any) => (typeof label === "string" ? label : label.name) === "bridge-blocked")) {
        await updateLabels(issue, "blocked");
      }

      continue;
    }
    if (activeTasks.size >= maxConcurrentTasks) {

      continue;
    }
    const releaseAssignment = isAssignment ? assignmentSlots.acquire() : undefined;
    if (isAssignment && !releaseAssignment) continue;
    processed.add(issue.number);
    if (releaseAssignment) assignmentReleases.set(issue.number, releaseAssignment);
    const taskPromise = processIssue(issue).finally(async () => {
      activeTasks.delete(issue.number);
      const parsed = (() => { try { return parseTask(issue.body); } catch { return undefined; } })();
      if (parsed?.operation === "assignment.execute") {
        const state = await readAssignmentState(issue.number, parsed).catch(() => undefined);
        if ((state?.state === "failed-awaiting-resolution" && state.slotHeld !== false) ||
            (state?.state === "invalidated-dependency-review" && state.slotHeld === true)) {
          // Preserve a slot only when durable state says uncertain side effects
          // still require a hold. Pre-execution rejection has slotHeld=false.
        } else {
          assignmentReleases.get(issue.number)?.(); assignmentReleases.delete(issue.number);
        }
      } else { assignmentReleases.get(issue.number)?.(); assignmentReleases.delete(issue.number); }

    });
    activeTasks.set(issue.number, taskPromise);
  }
}

let wakeMainLoop: (() => void) | undefined;

function waitForNextPoll(): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      wakeMainLoop = undefined;
      resolve();
    }, pollMs);
    wakeMainLoop = () => {
      clearTimeout(timer);
      wakeMainLoop = undefined;
      resolve();
    };
  });
}

async function main() {
  await ensureLabel("bridge-task", "0e8a16");
  await ensureLabel("bridge-complete", "1d76db");
  await ensureLabel("bridge-failed", "d73a4a");
  await ensureLabel("bridge-running", "fbca04");
  await ensureLabel("bridge-review", "0e8a16");
  await ensureLabel("bridge-blocked", "cfd3d7");
  await ensureLabel("bridge-invalidated", "b60205");
  await ensureLabel("bridge-rejected", "8250df");
  console.error(`Mqaphi mailbox agent started for ${repo}; workspace=${path.basename(workspace!)}; poll interval=${pollMs}ms.`);
  while (!stopping) {
    try { await poll(); }
    catch (error) { console.error(error instanceof Error ? error.message : "Mailbox poll error."); }
    if (!stopping) await waitForNextPoll();
  }
}

let shutdownPromise: Promise<void> | undefined;

async function shutdown(): Promise<void> {
  if (shutdownPromise) return await shutdownPromise;
  stopping = true;
  // Wake an idle poll loop immediately rather than waiting up to one full interval.
  wakeMainLoop?.();
  // An approval that cannot be answered after shutdown must fail closed, not
  // leave a worker waiting for the five-minute approval timeout.
  pendingApprovals.rejectAll();
  shutdownPromise = (async () => {
    // Stop scheduling first, then let already-started work unwind and persist
    // its terminal/held state before the process exits.
    await Promise.allSettled([...activeTasks.values()]);
  })();
  await shutdownPromise;
}

process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });
void main();
