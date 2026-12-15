import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assignmentPlanFingerprint, countOccupiedSlots, makeDurableAssignment, transitionAssignment } from "./assignment-lifecycle.js";

const repo = "King23Melo/chatgpt-vscode-bridge";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const agentEntry = path.join(root, "packages/mailbox-agent/src/agent.ts");

type MockIssue = { number: number; body: string; user: { login: string }; labels: { name: string }[] };
type MockComment = { id: number; user: { login: string }; body: string };

function taskBody(taskId: string, operation: string, args: Record<string, unknown>): string {
  return "<!-- the-bridge-task:v1 -->\n" + JSON.stringify({ schemaVersion: 1, taskId, operation, args });
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function readBody(request: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

class AgentHarness {
  readonly comments = new Map<number, MockComment[]>();
  readonly issues: MockIssue[];
  readonly requests: string[] = [];
  private readonly processOutput = new WeakMap<ChildProcess, { stdout: string; stderr: string; events: string[] }>();
  private readonly failedStateWrites = new Map<number, number>();
  private readonly failedLabelWrites = new Map<number, number>();
  private readonly failedCommandReceiptWrites = new Map<number, number>();
  private pauseRule: { issueNumber: number; marker: string; wait: Promise<void>; release: () => void } | undefined;
  private pauseReached = false;
  private nextCommentId = 1;
  private readonly server = createServer((request, response) => { void this.handle(request, response); });
  endpoint = "";

  constructor(issues: MockIssue[], seededComments: Map<number, MockComment[]> = new Map()) {
    this.issues = issues;
    for (const [number, comments] of seededComments) this.comments.set(number, [...comments]);
  }

  async start(): Promise<void> {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Mock API server did not bind to a TCP port.");
    this.endpoint = `http://127.0.0.1:${address.port}`;
  }

  async close(): Promise<void> {
    this.server.close();
    await once(this.server, "close");
  }

  addComment(issueNumber: number, body: string): number {
    const list = this.comments.get(issueNumber) ?? [];
    const id = this.nextCommentId++;
    list.push({ id, user: { login: "King23Melo" }, body });
    this.comments.set(issueNumber, list);
    return id;
  }

  failNextDurableStateWrites(issueNumber: number, count = 1): void {
    this.failedStateWrites.set(issueNumber, count);
  }

  failNextLabelWrites(issueNumber: number, count = 1): void {
    this.failedLabelWrites.set(issueNumber, count);
  }

  failNextCommandReceiptWrites(issueNumber: number, count = 1): void {
    this.failedCommandReceiptWrites.set(issueNumber, count);
  }

  get remainingLabelWriteFailures(): number {
    return [...this.failedLabelWrites.values()].reduce((sum, count) => sum + count, 0);
  }

  pauseComment(issueNumber: number, marker: string): () => void {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    this.pauseRule = { issueNumber, marker, wait, release };
    this.pauseReached = false;
    return release;
  }

  get isPauseReached(): boolean { return this.pauseReached; }

  get remainingStateWriteFailures(): number {
    return [...this.failedStateWrites.values()].reduce((sum, count) => sum + count, 0);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.endpoint);
    this.requests.push(`${request.method} ${url.pathname}${url.search}`);
    if (request.method === "POST" && /\/repos\/[^/]+\/[^/]+\/labels$/.test(url.pathname)) {
      await readBody(request); json(response, 201, { name: "bridge-task" }); return;
    }
    if (request.method === "GET" && url.pathname === `/repos/${repo}/issues`) {
      const page = Math.max(1, Number(url.searchParams.get("page") ?? "1"));
      const start = (page - 1) * 100;
      json(response, 200, this.issues.slice(start, start + 100)); return;
    }
    const issueMatch = url.pathname.match(new RegExp(`^/repos/${repo}/issues/(\\d+)$`));
    if (issueMatch && (request.method === "GET" || request.method === "PATCH")) {
      const number = Number(issueMatch[1]);
      const issue = this.issues.find(item => item.number === number);
      if (request.method === "PATCH") {
        const update = await readBody(request);
        const failures = this.failedLabelWrites.get(number) ?? 0;
        if (issue && Array.isArray(update.labels) && failures > 0) {
          this.failedLabelWrites.set(number, failures - 1);
          json(response, 503, { message: "simulated transient lifecycle-label persistence failure" });
          return;
        }
        if (issue && Array.isArray(update.labels)) issue.labels = update.labels.map((name: string) => ({ name }));
      }
      json(response, issue ? 200 : 404, issue ?? { message: "Issue not found" }); return;
    }
    const commentsMatch = url.pathname.match(new RegExp(`^/repos/${repo}/issues/(\\d+)/comments$`));
    if (commentsMatch) {
      const number = Number(commentsMatch[1]);
      const list = this.comments.get(number) ?? [];
      if (request.method === "GET") { json(response, 200, list); return; }
      if (request.method === "POST") {
        const body = await readBody(request);
        const commentBody = String(body.body ?? "");
        const receiptFailures = this.failedCommandReceiptWrites.get(number) ?? 0;
        if (commentBody.includes("<!-- bridge-command-receipt:") && receiptFailures > 0) {
          this.failedCommandReceiptWrites.set(number, receiptFailures - 1);
          json(response, 503, { message: "simulated transient command-receipt persistence failure" });
          return;
        }
        const pause = this.pauseRule;
        if (pause && pause.issueNumber === number && commentBody.includes(pause.marker)) {
          this.pauseReached = true;
          await pause.wait;
          if (this.pauseRule === pause) this.pauseRule = undefined;
        }
        if (commentBody.includes("<!-- bridge-assignment-state:v1 -->")) {
          const failures = this.failedStateWrites.get(number) ?? 0;
          if (failures > 0) {
            this.failedStateWrites.set(number, failures - 1);
            json(response, 503, { message: "simulated transient durable-state persistence failure" });
            return;
          }
        }
        const comment = { id: this.nextCommentId++, user: { login: "King23Melo" }, body: commentBody };
        list.push(comment);
        this.comments.set(number, list);
        json(response, 201, comment); return;
      }
    }
    json(response, 404, { message: `Unhandled mock route ${request.method} ${url.pathname}` });
  }

  diagnostics(child: ChildProcess): string {
    const output = this.processOutput.get(child);
    const comments = Object.fromEntries([...this.comments.entries()].map(([number, items]) => [
      number,
      items.map(item => item.body)
    ]));
    return JSON.stringify({ endpoint: this.endpoint, requests: this.requests, comments, child: output }, null, 2);
  }

  spawnAgent(workspace: string, localAppData?: string, extraEnv: NodeJS.ProcessEnv = {}): ChildProcess {
    // Bind each assignment fixture to the temporary workspace used by this
    // real child process, and keep seeded lifecycle records consistent.
    for (const issue of this.issues) {
      const marker = "<!-- the-bridge-task:v1 -->";
      const markerIndex = issue.body.indexOf(marker);
      if (markerIndex < 0) continue;
      try {
        const envelope = JSON.parse(issue.body.slice(markerIndex + marker.length).trim()) as {
          schemaVersion: number; taskId: string; operation: string; args: Record<string, unknown>;
        };
        if (envelope.operation !== "assignment.execute") continue;
        envelope.args.expectedWorkspaceRoot ??= workspace;
        envelope.args.assignmentRevision ??= 1;
        issue.body = marker + "\n" + JSON.stringify(envelope);
        const fingerprint = assignmentPlanFingerprint({ taskId: envelope.taskId, operation: envelope.operation, args: envelope.args });
        for (const comment of this.comments.get(issue.number) ?? []) {
          const stateMarker = "<!-- bridge-assignment-state:v1 -->";
          const stateIndex = comment.body.indexOf(stateMarker);
          if (stateIndex < 0) continue;
          const record = JSON.parse(comment.body.slice(stateIndex + stateMarker.length).trim()) as Record<string, unknown>;
          record.planSha256 = fingerprint;
          record.expectedWorkspaceRoot = envelope.args.expectedWorkspaceRoot;
          record.envelopeRevision = envelope.args.assignmentRevision;
          comment.body = stateMarker + "\n" + JSON.stringify(record);
        }
      } catch (error) {
        throw new Error("Invalid assignment fixture during workspace binding: " + (error instanceof Error ? error.message : "unknown"));
      }
    }
    const child = spawn(process.execPath, ["--import", "tsx", agentEntry], {
      cwd: root,
      env: {
        ...process.env,
        BRIDGE_TEST_MODE: "1",
        BRIDGE_TEST_API_URL: this.endpoint,
        BRIDGE_MAILBOX_REPO: repo,
        BRIDGE_MAILBOX_ACTOR: "King23Melo",
        BRIDGE_WORKSPACE_ROOT: workspace,
        BRIDGE_POLL_INTERVAL_MS: "40",
        BRIDGE_MAX_CONCURRENT_TASKS: "2",
        BRIDGE_MAX_CONCURRENT_ASSIGNMENTS: "2",
        ...(localAppData ? { LOCALAPPDATA: localAppData } : {}),
        GITHUB_TOKEN: "integration-test-token",
        ...extraEnv
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    const output = { stdout: "", stderr: "", events: [] as string[] };
    this.processOutput.set(child, output);
    child.stdout?.on("data", chunk => { output.stdout += String(chunk); });
    child.stderr?.on("data", chunk => { output.stderr += String(chunk); });
    child.on("error", error => output.events.push("error: " + error.message));
    child.on("exit", (code, signal) => output.events.push("exit: " + String(code) + " signal: " + String(signal)));
    return child;
  }
}

async function waitFor(predicate: () => boolean, description: string, timeoutMs = 8_000, diagnostics?: () => string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${description}.${diagnostics ? "\n" + diagnostics() : ""}`);
}

function makeIssue(number: number, body: string): MockIssue {
  return { number, body, user: { login: "King23Melo" }, labels: [{ name: "bridge-task" }] };
}

function commentBodies(harness: AgentHarness, number: number): string[] {
  return (harness.comments.get(number) ?? []).map(comment => comment.body);
}

async function stopAgent(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Agent did not shut down within 5 seconds.")), 5_000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    child.stdin?.write(JSON.stringify({ type: "shutdown" }) + "\n");
    child.stdin?.end();
  });
}

test("a transient command-receipt failure blocks later commands until the earlier receipt is durable", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-command-receipt-order-"));
  const args = {
    assignmentId: "receipt-order-assignment",
    assignmentRevision: 1,
    expectedWorkspaceRoot: workspace,
    objective: "Verify ordered recovery of command receipts",
    guidelines: ["Do not execute assignment work during this lifecycle-only test"],
    steps: [{ id: "inspect", instruction: "Read workspace status", operation: "workspace.status", args: {} }]
  };
  const task = { taskId: "receipt-order-task", operation: "assignment.execute", args };
  const issue = makeIssue(1004, taskBody(task.taskId, task.operation, args));
  const queued = makeDurableAssignment({
    assignmentId: args.assignmentId, issueNumber: 1004, taskId: task.taskId, dependsOn: [],
    planSha256: assignmentPlanFingerprint(task), expectedWorkspaceRoot: workspace, envelopeRevision: 1
  });
  const succeeded = transitionAssignment(queued, { state: "agent-succeeded-awaiting-review", slotHeld: false });
  const seed: MockComment = {
    id: 1400, user: { login: "King23Melo" },
    body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(succeeded)}`
  };
  const harness = new AgentHarness([issue], new Map([[1004, [seed]]]));
  const acceptId = harness.addComment(1004, `/mqaphi accept ${args.assignmentId}`);
  const rejectId = harness.addComment(1004, `/mqaphi reject ${args.assignmentId} -- Later review rejected this work`);
  harness.failNextCommandReceiptWrites(1004, 1);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, 1004).some(body => body.includes(`<!-- bridge-command-receipt:${acceptId} -->`)) &&
        commentBodies(harness, 1004).some(body => body.includes(`<!-- bridge-command-receipt:${rejectId} -->`)) &&
        commentBodies(harness, 1004).some(body => body.includes("bridge-assignment-state:v1") && body.includes('"state":"invalidated-dependency-review"')),
      "ordered processing and durable receipts for both commands", 10_000, () => harness.diagnostics(child!)
    );
    const bodies = commentBodies(harness, 1004);
    const acceptReceipt = bodies.find(body => body.includes(`<!-- bridge-command-receipt:${acceptId} -->`))!;
    assert.match(acceptReceipt, /"status":"processed"/);
    assert.equal(bodies.some(body => body.includes(`<!-- bridge-command-error:${acceptId} -->`)), false,
      "the earlier accepted command must not be misclassified after the later rejection");
    const records = bodies.filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    assert.equal(records.at(-1)?.state, "invalidated-dependency-review");
    assert.equal(records.at(-1)?.leadEngineer?.decision, "rejected");
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("actual mailbox-agent process polls a local API and completes a read-only task", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-integration-"));
  const issue = makeIssue(701, taskBody("integration-list", "workspace.list", { directory: "." }));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(() => commentBodies(harness, 701).some(body => body.includes("<!-- bridge-result:integration-list -->")), "agent result comment", 8_000, () => harness.diagnostics(child!));
    const result = commentBodies(harness, 701).find(body => body.includes("<!-- bridge-result:integration-list -->")) ?? "";
    assert.match(result, /"ok":true/);
    assert.ok(harness.requests.some(request => request.startsWith("GET ") && request.includes("/issues")));
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});


test("rejection of an accepted prerequisite invalidates a live dependent before its next scoped mutation", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-reject-"));
  const rootArgs = {
    assignmentId: "root-assignment",
    objective: "Prerequisite already completed",
    guidelines: ["Do not rerun completed work"],
    steps: [{ id: "root-inspect", instruction: "Inspect workspace", operation: "workspace.list", args: { directory: "." } }]
  };
  const rootTask = { taskId: "root-task", operation: "assignment.execute", args: rootArgs };
  const dependentArgs = {
    assignmentId: "dependent-assignment",
    dependsOn: ["root-assignment"],
    objective: "Create a file only while prerequisite remains accepted",
    guidelines: ["Respect prerequisite rejection", "Do not begin a dependent mutation after prerequisite rejection"],
    steps: [
      { id: "inspect", instruction: "Inspect the isolated workspace before the dependent mutation", operation: "workspace.list", args: { directory: "." } },
      { id: "create", instruction: "Create a test file only if the prerequisite remains accepted", operation: "workspace.create", args: { path: "must-not-exist.txt", content: "must not be written" } }
    ]
  };
  const dependentTask = { taskId: "dependent-task", operation: "assignment.execute", args: dependentArgs };
  const rootIssue = makeIssue(703, taskBody(rootTask.taskId, rootTask.operation, rootArgs));
  const dependentIssue = makeIssue(704, taskBody(dependentTask.taskId, dependentTask.operation, dependentArgs));
  const rootBase = makeDurableAssignment({
    assignmentId: "root-assignment", issueNumber: 703, taskId: "root-task", dependsOn: [],
    planSha256: assignmentPlanFingerprint(rootTask)
  });
  const rootSucceeded = transitionAssignment(rootBase, { state: "agent-succeeded-awaiting-review", slotHeld: false });
  const rootAccepted = transitionAssignment(rootSucceeded, {
    state: "lead-engineer-accepted", slotHeld: false,
    leadEngineer: { decision: "accepted", actor: "King23Melo", at: new Date().toISOString() }
  });
  const rootSeed: MockComment = {
    id: 910, user: { login: "King23Melo" },
    body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(rootAccepted)}`
  };
  const harness = new AgentHarness([rootIssue, dependentIssue], new Map([[703, [rootSeed]]]));
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    const releaseStepResult = harness.pauseComment(704, "<!-- bridge-step-result:dependent-task:inspect -->");
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(() => harness.isPauseReached, "dependent checkpoint before its mutation", 8_000, () => harness.diagnostics(child!));
    // Inject the transient write failure only after the dependent has completed
    // its read-only checkpoint but before it can begin the mutation step.
    harness.failNextDurableStateWrites(704, 1);
    harness.addComment(703, "/bridge reject root-assignment -- prerequisite rejected during runtime qualification");
    await waitFor(() => harness.remainingStateWriteFailures === 0, "simulated dependent persistence failure", 8_000, () => harness.diagnostics(child!));
    await waitFor(() => commentBodies(harness, 704)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .some(body => {
        const record = JSON.parse(body.slice(body.indexOf("-->") + 3).trim());
        return record.state === "invalidated-dependency-review";
      }), "dependent durable invalidation after retry", 8_000, () => harness.diagnostics(child!));
    // Release the paused result post. The next-step boundary must observe the
    // durable/in-memory invalidation and prevent the scoped create operation.
    releaseStepResult();
    await new Promise(resolve => setTimeout(resolve, 250));
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(path.join(workspace, "must-not-exist.txt"))));
    await waitFor(() => commentBodies(harness, 704)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .some(body => {
        const record = JSON.parse(body.slice(body.indexOf("-->") + 3).trim());
        return record.state === "invalidated-dependency-review";
      }), "dependent durable invalidation after retry", 8_000, () => harness.diagnostics(child!));
    await waitFor(() => commentBodies(harness, 704).some(body => body.includes("<!-- bridge-result:dependent-task -->")), "dependent terminal result", 8_000, () => harness.diagnostics(child!));
    const latest = commentBodies(harness, 704)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim())).at(-1);
    assert.equal(latest.state, "invalidated-dependency-review");
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("shutdown denies a pending approval and drains the actual mailbox-agent process", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-shutdown-"));
  const issue = makeIssue(705, taskBody("shutdown-task", "workspace.create", { path: "should-not-exist.txt", content: "no write" }));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(() => stdout.includes('"type":"approval_required"'), "pending approval before shutdown", 8_000, () => harness.diagnostics(child!));
    await stopAgent(child);
    await waitFor(() => commentBodies(harness, 705).some(body => body.includes("<!-- bridge-result:shutdown-task -->")), "shutdown failure result", 8_000, () => harness.diagnostics(child!));
    const result = commentBodies(harness, 705).find(body => body.includes("<!-- bridge-result:shutdown-task -->")) ?? "";
    assert.match(result, /denied|did not approve/i);
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(path.join(workspace, "should-not-exist.txt"))));
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("actual process restart converts persisted running work to held failure without replay", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-restart-"));
  const args = {
    assignmentId: "restart-proof",
    objective: "Prove interrupted work is not replayed",
    guidelines: ["Do not replay uncertain work"],
    steps: [{ id: "inspect", instruction: "List the isolated workspace", operation: "workspace.list", args: { directory: "." } }]
  };
  const task = { taskId: "restart-task", operation: "assignment.execute", args };
  const body = taskBody(task.taskId, task.operation, args);
  const issue = makeIssue(702, body);
  const initial = makeDurableAssignment({
    assignmentId: "restart-proof",
    issueNumber: 702,
    taskId: "restart-task",
    dependsOn: [],
    planSha256: assignmentPlanFingerprint(task)
  });
  const interrupted = transitionAssignment(initial, {
    state: "running",
    slotHeld: true,
    startedAt: new Date().toISOString(),
    activeStepId: "inspect",
    nextStepIndex: 0
  });
  const seed: MockComment = {
    id: 900,
    user: { login: "King23Melo" },
    body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(interrupted)}`
  };
  const harness = new AgentHarness([issue], new Map([[702, [seed]]]));
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(() => commentBodies(harness, 702).filter(body => body.includes("<!-- bridge-assignment-state:v1 -->")).length > 1, "recovered durable assignment state", 8_000, () => harness.diagnostics(child!));
    const states = commentBodies(harness, 702)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    const latest = states[states.length - 1];
    assert.equal(latest.state, "failed-awaiting-resolution");
    assert.equal(latest.slotHeld, true);
    assert.equal(latest.nextStepIndex, 0);
    assert.deepEqual(latest.completedStepIds, []);
    await waitFor(
      () => commentBodies(harness, 702).some(body => body.includes("<!-- bridge-result:restart-task -->")),
      "recovered interrupted assignment terminal evidence",
      8_000,
      () => harness.diagnostics(child!)
    );
    const bodies = commentBodies(harness, 702);
    assert.equal(bodies.some(body => body.includes("<!-- bridge-started:restart-task -->")), false);
    const terminal = bodies.find(body => body.includes("<!-- bridge-result:restart-task -->"))!;
    const terminalPayload = JSON.parse(terminal.slice(terminal.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(terminalPayload.executionState, "failed-awaiting-resolution");
    assert.equal(terminalPayload.checkpoint, 0);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});



test("test-only checkpoint pause survives process restart and resumes only after explicit Lead Engineer command", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-test-pause-"));
  const fixturePath = path.join(workspace, "checkpoint-fixture.txt");
  const args = {
    assignmentId: "pause-recovery-proof",
    objective: "Pause after a durable first checkpoint and prove explicit restart recovery",
    guidelines: ["Test-only pause must not run in production", "Do not replay the completed fixture creation"],
    testPauseAfterCheckpoint: 1,
    steps: [
      { id: "create-fixture", instruction: "Create the deterministic recovery fixture", operation: "workspace.create", args: { path: "checkpoint-fixture.txt", content: "created-once" } },
      { id: "read-fixture", instruction: "Read the existing fixture after explicit resume", operation: "workspace.read", args: { path: "checkpoint-fixture.txt", startLine: 1, maxLines: 10 } }
    ]
  };
  const issue = makeIssue(730, taskBody("pause-recovery-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(() => commentBodies(harness, 730).some(body => body.includes("<!-- bridge-assignment-state:v1 -->") &&
      body.includes('"state":"paused-at-checkpoint"')), "durable checkpoint pause", 10_000, () => harness.diagnostics(child!));
    const fs = await import("node:fs/promises");
    assert.equal(await fs.readFile(fixturePath, "utf8"), "created-once");
    let states = commentBodies(harness, 730)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    let latest = states[states.length - 1];
    assert.equal(latest.state, "paused-at-checkpoint");
    assert.equal(latest.pausedAtCheckpoint, 1);
    assert.equal(latest.nextStepIndex, 1);
    assert.deepEqual(latest.completedStepIds, ["create-fixture"]);
    assert.equal(latest.slotHeld, true);

    await stopAgent(child);
    child = harness.spawnAgent(workspace);
    await new Promise(resolve => setTimeout(resolve, 250));
    states = commentBodies(harness, 730)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    latest = states[states.length - 1];
    assert.equal(latest.state, "paused-at-checkpoint", "restart must preserve deliberate pause, not convert it into an ordinary failure");
    assert.equal(latest.nextStepIndex, 1);
    assert.equal(commentBodies(harness, 730).some(body => body.includes("<!-- bridge-step-started:pause-recovery-task:read-fixture -->")), false,
      "the next step must not execute automatically after restart");

    const resumeCommandId = harness.addComment(730, "/mqaphi resolve pause-recovery-proof resume");
    await waitFor(() => commentBodies(harness, 730).some(body => body.includes("<!-- bridge-result:pause-recovery-task -->") && body.includes('"executionState":"agent-succeeded-awaiting-review"')),
      "completion after explicit resume", 10_000, () => harness.diagnostics(child!));
    await waitFor(() => commentBodies(harness, 730).some(body => body.includes(`<!-- bridge-command-receipt:${resumeCommandId} -->`)),
      "durable receipt for the Lead Engineer resume command", 8_000, () => harness.diagnostics(child!));
    const result = commentBodies(harness, 730).find(body => body.includes("<!-- bridge-result:pause-recovery-task -->") && body.includes('"executionState":"agent-succeeded-awaiting-review"'))!;
    assert.match(result, /created-once/);
    assert.equal(await fs.readFile(fixturePath, "utf8"), "created-once", "completed mutation must not be replayed during resume");
    states = commentBodies(harness, 730)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    latest = states[states.length - 1];
    assert.equal(latest.state, "agent-succeeded-awaiting-review");
    assert.equal(latest.nextStepIndex, 2);
    assert.deepEqual(latest.completedStepIds, ["create-fixture", "read-fixture"]);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("actual agent restore preserves an external file replacement in a safety backup", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-restore-race-"));
  const localAppData = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-restore-appdata-"));
  const target = path.join(workspace, "target.txt");
  const original = "original content";
  const editedByAgent = "agent replacement";
  const external = "external replacement made after backup creation";
  await (await import("node:fs/promises")).writeFile(target, original);
  const digest = (await import("node:crypto")).createHash("sha256").update(original).digest("hex");
  const writeIssue = makeIssue(721, taskBody("restore-seed", "workspace.write", {
    path: "target.txt", content: editedByAgent, expectedSha256: digest
  }));
  const harness = new AgentHarness([writeIssue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace, localAppData);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(() => stdout.split(/\r?\n/).some(line => {
      try { const event = JSON.parse(line); return event.type === "approval_required" && event.taskId === "restore-seed"; }
      catch { return false; }
    }), "initial write approval", 8_000, () => harness.diagnostics(child!));
    const writeApproval = stdout.split(/\r?\n/).map(line => {
      try { return JSON.parse(line); } catch { return undefined; }
    }).find(event => event?.type === "approval_required" && event.taskId === "restore-seed");
    assert.ok(writeApproval);
    child.stdin?.write(JSON.stringify({ type: "approval_response", approvalId: writeApproval.approvalId, approved: true }) + "\n");
    await waitFor(() => commentBodies(harness, 721).some(body => body.includes("<!-- bridge-result:restore-seed -->")), "initial write result", 8_000, () => harness.diagnostics(child!));
    const writeComment = commentBodies(harness, 721).find(body => body.includes("<!-- bridge-result:restore-seed -->") )!;
    const writePayload = JSON.parse(writeComment.slice(writeComment.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(writePayload.ok, true);
    const backupId = writePayload.result.backupId;
    assert.match(backupId, /^[0-9a-f-]{36}$/i);

    // Simulate a separate local process replacing the file after the Bridge
    // created its backup but before the user approves restoration.
    const fs = await import("node:fs/promises");
    await fs.writeFile(target, external);
    const restoreIssue = makeIssue(722, taskBody("restore-external", "workspace.restore", { backupId }));
    harness.issues.push(restoreIssue);
    await waitFor(() => stdout.split(/\r?\n/).some(line => {
      try { const event = JSON.parse(line); return event.type === "approval_required" && event.taskId === "restore-external"; }
      catch { return false; }
    }), "restore approval after external replacement", 8_000, () => harness.diagnostics(child!));
    const restoreApproval = stdout.split(/\r?\n/).map(line => {
      try { return JSON.parse(line); } catch { return undefined; }
    }).find(event => event?.type === "approval_required" && event.taskId === "restore-external");
    assert.ok(restoreApproval);
    child.stdin?.write(JSON.stringify({ type: "approval_response", approvalId: restoreApproval.approvalId, approved: true }) + "\n");
    await waitFor(() => commentBodies(harness, 722).some(body => body.includes("<!-- bridge-result:restore-external -->")), "restore result", 8_000, () => harness.diagnostics(child!));
    const restoreComment = commentBodies(harness, 722).find(body => body.includes("<!-- bridge-result:restore-external -->") )!;
    const restorePayload = JSON.parse(restoreComment.slice(restoreComment.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(restorePayload.ok, true);
    assert.equal(await fs.readFile(target, "utf8"), original);
    const safetyBackupId = restorePayload.result.safetyBackupId;
    assert.match(safetyBackupId, /^[0-9a-f-]{36}$/i);
    const safetyBackup = path.join(localAppData, "TheBridge", "backups", safetyBackupId + ".bak");
    assert.equal(await fs.readFile(safetyBackup, "utf8"), external);
    const audit = await fs.readFile(path.join(localAppData, "TheBridge", "audit.jsonl"), "utf8");
    assert.match(audit, new RegExp(safetyBackupId));
    assert.match(audit, /"action":"restore_file"/);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
    await rm(localAppData, { recursive: true, force: true });
  }
});


test("resuming a recovered assignment retries only the failed step and preserves completed checkpoints", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-resume-"));
  const args = {
    assignmentId: "resume-proof",
    objective: "Prove restart recovery resumes at the failed step without replaying completed work",
    guidelines: ["Preserve completed checkpoints", "Retry the failed step before advancing"],
    steps: [
      { id: "already-completed", instruction: "This step was completed before restart", operation: "workspace.status", args: {} },
      { id: "retry-after-restart", instruction: "Retry this read-only step after restart", operation: "workspace.list", args: { directory: "." } },
      { id: "post-restart-sentinel", instruction: "Run the sentinel after the retry succeeds", operation: "workspace.list", args: { directory: "." } }
    ]
  };
  const task = { taskId: "resume-task", operation: "assignment.execute", args };
  const issue = makeIssue(706, taskBody(task.taskId, task.operation, args));
  const initial = makeDurableAssignment({
    assignmentId: "resume-proof",
    issueNumber: 706,
    taskId: "resume-task",
    dependsOn: [],
    planSha256: assignmentPlanFingerprint(task)
  });
  const failed = transitionAssignment(initial, {
    state: "failed-awaiting-resolution",
    slotHeld: true,
    startedAt: new Date().toISOString(),
    completedStepIds: ["already-completed"],
    nextStepIndex: 1,
    failedStepId: "retry-after-restart",
    error: "Simulated interrupted step; workspace was inspected and is safe to retry."
  });
  const stateComment: MockComment = {
    id: 900,
    user: { login: "King23Melo" },
    body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(failed)}`
  };
  const resumeCommand: MockComment = {
    id: 901,
    user: { login: "King23Melo" },
    body: "/bridge resolve resume-proof resume"
  };
  const harness = new AgentHarness([issue], new Map([[706, [stateComment, resumeCommand]]]));
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, 706).some(body => body.includes("<!-- bridge-result:resume-task -->")),
      "resumed assignment result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const bodies = commentBodies(harness, 706);
    assert.equal(bodies.some(body => body.includes("<!-- bridge-step-started:resume-task:already-completed -->")), false,
      "completed pre-restart step must not be replayed");
    assert.equal(bodies.some(body => body.includes("<!-- bridge-step-started:resume-task:retry-after-restart -->")), true,
      "failed step must be retried; mailbox evidence: " + JSON.stringify(bodies));
    assert.equal(bodies.some(body => body.includes("<!-- bridge-step-started:resume-task:post-restart-sentinel -->")), true,
      "sentinel must run after the retry succeeds");
    const states = bodies
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    const latest = states.at(-1);
    assert.equal(latest.state, "agent-succeeded-awaiting-review");
    assert.equal(latest.slotHeld, false);
    assert.equal(latest.nextStepIndex, 3);
    assert.deepEqual(latest.completedStepIds, ["already-completed", "retry-after-restart", "post-restart-sentinel"]);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});


test("standalone npm dependency installation still requires interactive approval", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-install-approval-"));
  const fs = await import("node:fs/promises");
  await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({
    name: "mqaphi-install-approval-fixture",
    version: "1.0.0",
    private: true
  }));
  const issue = makeIssue(710, taskBody("standalone-install-task", "workspace.install", {}));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(() => stdout.includes('"type":"approval_required"'), "standalone install approval prompt", 8_000, () => harness.diagnostics(child!));
    const event = stdout.split(/\r?\n/).map(line => {
      try { return JSON.parse(line); } catch { return undefined; }
    }).find(item => item?.type === "approval_required" && item.taskId === "standalone-install-task");
    assert.ok(event);
    child.stdin?.write(JSON.stringify({ type: "approval_response", approvalId: event.approvalId, approved: false }) + "\n");
    await waitFor(
      () => commentBodies(harness, 710).some(body => body.includes("<!-- bridge-result:standalone-install-task -->")),
      "standalone install denial result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const resultComment = commentBodies(harness, 710).find(body => body.includes("<!-- bridge-result:standalone-install-task -->"))!;
    const payload = JSON.parse(resultComment.slice(resultComment.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, false);
    assert.match(JSON.stringify(payload), /denied|did not approve/i);
    assert.equal(await fs.stat(path.join(workspace, "package-lock.json")).then(() => true, () => false), false);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("user-authored assignment scope authorizes bounded npm dependency installation without a per-step approval prompt", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-install-"));
  const fs = await import("node:fs/promises");
  await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({
    name: "mqaphi-install-fixture",
    version: "1.0.0",
    private: true
  }));
  const args = {
    assignmentId: "install-proof",
    objective: "Install dependencies using the fixed npm install operation",
    guidelines: ["Use only the fixed npm install operation", "Do not add or remove dependencies"],
    steps: [{
      id: "install-dependencies",
      instruction: "Run npm install without adding or removing packages",
      operation: "workspace.install",
      args: {}
    }]
  };
  const issue = makeIssue(709, taskBody("install-autonomy-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(
      () => commentBodies(harness, 709).some(body => body.includes("<!-- bridge-result:install-autonomy-task -->")),
      "task-scoped dependency install result",
      20_000,
      () => harness.diagnostics(child!)
    );
    const resultComment = commentBodies(harness, 709).find(body => body.includes("<!-- bridge-result:install-autonomy-task -->"))!;
    const payload = JSON.parse(resultComment.slice(resultComment.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.result.completed[0].result.exitCode, 0);
    assert.equal(stdout.includes('"type":"approval_required"'), false,
      "dependency installation explicitly listed in the immutable assignment must not request individual approval");
    assert.equal(await fs.stat(path.join(workspace, "package-lock.json")).then(() => true, () => false), true,
      "npm install must create the project lockfile even when the fixture has no external dependencies");
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("user-authored assignment scope authorizes the named project build without a per-step approval prompt", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-build-"));
  const fs = await import("node:fs/promises");
  await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({
    name: "mqaphi-build-fixture",
    private: true,
    scripts: { build: "node -p 12345" }
  }));
  const args = {
    assignmentId: "build-proof",
    objective: "Run the project's explicitly named build script without an individual approval prompt",
    guidelines: ["Run only the named build script", "Do not modify project files"],
    steps: [{
      id: "build-project",
      instruction: "Run the package build script",
      operation: "workspace.validate",
      args: { script: "build" }
    }]
  };
  const issue = makeIssue(708, taskBody("build-autonomy-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(
      () => commentBodies(harness, 708).some(body => body.includes("<!-- bridge-result:build-autonomy-task -->")),
      "task-scoped autonomous build result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const resultComment = commentBodies(harness, 708).find(body => body.includes("<!-- bridge-result:build-autonomy-task -->"))!;
    const payload = JSON.parse(resultComment.slice(resultComment.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, true);
    assert.equal(payload.result.completed[0].result.exitCode, 0);
    assert.match(payload.result.completed[0].result.stdout, /12345/);
    assert.equal(stdout.includes('"type":"approval_required"'), false,
      "a build explicitly named in the immutable assignment must not request individual approval");
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("user-authored assignment scope can run an explicitly named project-specific npm script", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-custom-script-"));
  const fs = await import("node:fs/promises");
  await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({
    name: "mqaphi-custom-script-fixture",
    private: true,
    scripts: { "test:smoke": "node -p 24680" }
  }));
  const args = {
    assignmentId: "custom-script-proof",
    objective: "Run a project-specific npm script that is explicitly named in this assignment",
    guidelines: ["Run only test:smoke", "Do not modify project files"],
    steps: [{
      id: "run-project-specific-script",
      instruction: "Run the exact test:smoke script from package.json",
      operation: "workspace.validate",
      args: { script: "test:smoke" }
    }]
  };
  const issue = makeIssue(710, taskBody("custom-script-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(
      () => commentBodies(harness, 710).some(body => body.includes("<!-- bridge-result:custom-script-task -->")),
      "project-specific npm script result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const resultComment = commentBodies(harness, 710).find(body => body.includes("<!-- bridge-result:custom-script-task -->"))!;
    const payload = JSON.parse(resultComment.slice(resultComment.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.result.completed[0].result.exitCode, 0);
    assert.match(payload.result.completed[0].result.stdout, /24680/);
    assert.equal(stdout.includes('"type":"approval_required"'), false,
      "the exact project-specific script in the immutable assignment must not request individual approval");
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("deployment scripts retain interactive approval inside an otherwise autonomous assignment", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-deployment-gate-"));
  const fs = await import("node:fs/promises");
  await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({
    name: "mqaphi-deployment-gate-fixture",
    private: true,
    scripts: { "deploy:staging": "node -p 13579" }
  }));
  const args = {
    assignmentId: "deployment-gate-proof",
    objective: "Verify that deployment-named scripts retain a consequential-action approval gate",
    guidelines: ["Run only deploy:staging", "Do not change project files"],
    steps: [{
      id: "run-deploy-staging",
      instruction: "Run the explicitly named deployment script after interactive approval",
      operation: "workspace.validate",
      args: { script: "deploy:staging" }
    }]
  };
  const issue = makeIssue(712, taskBody("sensitive-script-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(
      () => stdout.split(/\r?\n/).some(line => {
        try { return JSON.parse(line).type === "approval_required"; } catch { return false; }
      }),
      "deployment script approval request",
      8_000,
      () => harness.diagnostics(child!)
    );
    const approvalEvent = stdout.split(/\r?\n/).map(line => {
      try { return JSON.parse(line); } catch { return undefined; }
    }).find(event => event?.type === "approval_required");
    assert.ok(approvalEvent);
    assert.equal(approvalEvent.taskId, "sensitive-script-task-run-deploy-staging");
    child.stdin?.write(JSON.stringify({
      type: "approval_response", approvalId: approvalEvent.approvalId, approved: true
    }) + "\n");
    await waitFor(
      () => commentBodies(harness, 712).some(body => body.includes("<!-- bridge-result:sensitive-script-task -->")),
      "approved deployment script result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const resultComment = commentBodies(harness, 712).find(body => body.includes("<!-- bridge-result:sensitive-script-task -->"))!;
    const payload = JSON.parse(resultComment.slice(resultComment.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.match(payload.result.completed[0].result.stdout, /13579/);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("user-authored assignment scope authorizes routine file creation without a per-step approval prompt", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-autonomy-"));
  const args = {
    assignmentId: "autonomy-proof",
    objective: "Create one explicitly scoped file without interrupting the user for per-file approval",
    guidelines: ["Stay within the selected workspace", "Create only the named file"],
    steps: [{
      id: "create-scoped-file",
      instruction: "Create the file explicitly named in this assignment",
      operation: "workspace.create",
      args: { path: "mqaphi-scoped-work.txt", content: "Created under task-scoped authorization.\\n" }
    }]
  };
  const issue = makeIssue(707, taskBody("autonomy-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(
      () => commentBodies(harness, 707).some(body => body.includes("<!-- bridge-result:autonomy-task -->")),
      "task-scoped autonomous file creation result",
      8_000,
      () => harness.diagnostics(child!)
    );
    assert.equal(stdout.includes('"type":"approval_required"'), false,
      "routine assignment-scoped file creation must not request a separate approval");
    const fs = await import("node:fs/promises");
    assert.equal(await fs.readFile(path.join(workspace, "mqaphi-scoped-work.txt"), "utf8"),
      "Created under task-scoped authorization.\\n");
    const states = commentBodies(harness, 707)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    assert.equal(states.at(-1).state, "agent-succeeded-awaiting-review", JSON.stringify(states.at(-1)));
    assert.equal(states.at(-1).slotHeld, false);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("wrong assignment workspace is rejected before the first operation and reported with identity evidence", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-actual-root-"));
  const expectedWorkspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-expected-root-"));
  const args = {
    assignmentId: "wrong-root-proof",
    expectedWorkspaceRoot: expectedWorkspace,
    assignmentRevision: 1,
    objective: "Reject execution when the selected workspace differs",
    guidelines: ["Do not create files in the wrong workspace"],
    steps: [{ id: "must-not-run", instruction: "Create a sentinel only if identity matches", operation: "workspace.create", args: { path: "must-not-exist.txt", content: "wrong workspace" } }]
  };
  const issue = makeIssue(730, taskBody("wrong-root-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, 730).some(body => body.includes("<!-- bridge-result:wrong-root-task -->")),
      "wrong-workspace rejection result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const result = commentBodies(harness, 730).find(body => body.includes("<!-- bridge-result:wrong-root-task -->"))!;
    const payload = JSON.parse(result.slice(result.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, false);
    assert.equal(payload.taskId, "wrong-root-task");
    assert.equal(payload.assignmentId, "wrong-root-proof");
    assert.equal(payload.assignmentRevision, 1);
    assert.equal(payload.executionState, "failed-awaiting-resolution");
    assert.equal(payload.outcome, "expected-rejection");
    assert.equal(payload.phase, "workspace-identity-preflight");
    assert.match(payload.error, /Pre-execution workspace identity rejection: Workspace identity mismatch/);
    const states = commentBodies(harness, 730)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    assert.equal(states.at(-1).slotHeld, false);
    assert.equal(countOccupiedSlots(states.slice(-1)), 0);
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(path.join(workspace, "must-not-exist.txt"))));
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
    await rm(expectedWorkspace, { recursive: true, force: true });
  }
});

test("restart recovery refuses to resume when the active workspace differs from the assignment root", async () => {
  const activeWorkspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-resume-active-"));
  const originalWorkspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-agent-resume-original-"));
  const args = {
    assignmentId: "restart-root-proof",
    expectedWorkspaceRoot: originalWorkspace,
    assignmentRevision: 2,
    objective: "Resume only in the original assigned workspace",
    guidelines: ["Never substitute the newly opened workspace"],
    steps: [{ id: "must-not-resume", instruction: "Create a sentinel only in the original workspace", operation: "workspace.create", args: { path: "resume-must-not-run.txt", content: "wrong workspace" } }]
  };
  const task = { taskId: "restart-root-task", operation: "assignment.execute", args };
  const issue = makeIssue(731, taskBody(task.taskId, task.operation, args));
  const initial = makeDurableAssignment({
    assignmentId: "restart-root-proof",
    issueNumber: 731,
    taskId: task.taskId,
    dependsOn: [],
    planSha256: assignmentPlanFingerprint(task),
    expectedWorkspaceRoot: originalWorkspace,
    envelopeRevision: 2
  });
  const interrupted = transitionAssignment(initial, {
    state: "running",
    slotHeld: true,
    startedAt: new Date().toISOString(),
    activeStepId: "must-not-resume"
  });
  const seed: MockComment = {
    id: 930,
    user: { login: "King23Melo" },
    body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(interrupted)}`
  };
  const harness = new AgentHarness([issue], new Map([[731, [seed]]]));
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(activeWorkspace);
    await waitFor(
      () => commentBodies(harness, 731).some(body => body.includes("<!-- bridge-result:restart-root-task -->")),
      "workspace-bound restart rejection",
      8_000,
      () => harness.diagnostics(child!)
    );
    const result = commentBodies(harness, 731).find(body => body.includes("<!-- bridge-result:restart-root-task -->"))!;
    const payload = JSON.parse(result.slice(result.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, false);
    assert.equal(payload.executionState, "failed-awaiting-resolution");
    assert.equal(payload.checkpoint, 0);
    assert.match(payload.error, /Workspace identity mismatch/);
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(path.join(activeWorkspace, "resume-must-not-run.txt"))));
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(path.join(originalWorkspace, "resume-must-not-run.txt"))));
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(activeWorkspace, { recursive: true, force: true });
    await rm(originalWorkspace, { recursive: true, force: true });
  }
});


test("recovery inventory IPC verifies workspace identity and remains read-only", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-recovery-ipc-"));
  const localAppData = await mkdtemp(path.join(os.tmpdir(), "mqaphi-recovery-ipc-data-"));
  const issue = makeIssue(792, taskBody("recovery-ipc-idle", "workspace.status", {}));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace, localAppData);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    child.stdin?.write(JSON.stringify({
      type: "workspace_backups_request",
      requestId: "recovery-inventory-test"
    }) + "\n");
    await waitFor(
      () => stdout.includes('"type":"workspace_backups_response"') && stdout.includes('"requestId":"recovery-inventory-test"'),
      "workspace recovery inventory response",
      8_000,
      () => harness.diagnostics(child!)
    );
    const responseLine = stdout.split(/\r?\n/).find(line =>
      line.includes('"type":"workspace_backups_response"') && line.includes('"requestId":"recovery-inventory-test"')
    );
    assert.ok(responseLine);
    const response = JSON.parse(responseLine) as {
      workspaceRoot: string; backups: unknown[]; truncated: boolean; error?: string
    };
    assert.equal(response.workspaceRoot, await realpath(workspace));
    assert.deepEqual(response.backups, []);
    assert.equal(response.truncated, false);
    assert.equal(response.error, undefined);
    await assert.rejects(
      import("node:fs/promises").then(fs => fs.readdir(path.join(localAppData, "TheBridge"))),
      { code: "ENOENT" }
    );
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
    await rm(localAppData, { recursive: true, force: true });
  }
});


test("actual mailbox-agent returns project health diagnostics without mutating the workspace", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-diagnostics-integration-"));
  const issue = makeIssue(790, taskBody("diagnostics-task", "workspace.diagnostics", {}));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, 790).some(body => body.includes("<!-- bridge-result:diagnostics-task -->")),
      "diagnostics result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const body = commentBodies(harness, 790).find(item => item.includes("<!-- bridge-result:diagnostics-task -->")) ?? "";
    const payloadText = body.slice(body.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim();
    const result = JSON.parse(payloadText) as { ok: boolean; result?: Record<string, unknown> };
    assert.equal(result.ok, true);
    assert.equal(typeof result.result?.workspacePath, "string");
    assert.equal(typeof (result.result?.runtime as Record<string, unknown>)?.node, "string");
    assert.equal(typeof (result.result?.runtime as Record<string, unknown>)?.npm, "string");
    assert.equal(typeof (result.result?.readiness as Record<string, unknown>)?.ready, "boolean");
    assert.equal((result.result?.project as Record<string, unknown>)?.nodeModulesPresent, false);
    const mailbox = result.result?.mailbox as Record<string, unknown>;
    assert.equal(mailbox?.available, true);
    assert.equal(typeof mailbox?.totalAssignments, "number");
    assert.equal(typeof mailbox?.occupiedSlots, "number");
    assert.equal(typeof mailbox?.availableSlots, "number");
    assert.ok(harness.requests.some(request => request.startsWith("GET ") && request.includes("/issues")));
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});



test("mailbox diagnostics inventory paginates beyond the first 100 issues", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-mailbox-pagination-"));
  const background = Array.from({ length: 100 }, (_, index) => ({
    number: 900 + index,
    body: taskBody("untrusted-" + index, "workspace.status", {}),
    user: { login: "untrusted-contributor" },
    labels: [{ name: "bridge-task" }]
  }));
  const diagnosticsIssue = makeIssue(1001, taskBody("mailbox-page-two", "workspace.diagnostics", {}));
  const harness = new AgentHarness([...background, diagnosticsIssue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, 1001).some(body => body.includes("<!-- bridge-result:mailbox-page-two -->")),
      "second-page mailbox diagnostics result",
      10_000,
      () => harness.diagnostics(child!)
    );
    const body = commentBodies(harness, 1001).find(item => item.includes("<!-- bridge-result:mailbox-page-two -->")) ?? "";
    const payloadText = body.slice(body.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim();
    const result = JSON.parse(payloadText) as { result?: { mailbox?: { mailboxIssueCount?: number } } };
    assert.equal(result.result?.mailbox?.mailboxIssueCount, 101);
    assert.ok(harness.requests.some(request => request.includes("page=2")));
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("expected envelope rejection is reported separately from execution failure", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-rejection-integration-"));
  const issue = makeIssue(795, taskBody("expected-rejection-task", "assignment.execute", { assignmentId: "expected-rejection-assignment", assignmentRevision: 1, expectedWorkspaceRoot: workspace, objective: "Reject an unsupported operation before execution", guidelines: ["Do not execute unsupported operations"], steps: [{ id: "invalid-step", instruction: "This operation must be rejected during envelope validation.", operation: "workspace.shell", args: { command: "must-not-run" } }] }));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, 795).some(body => body.includes("<!-- bridge-result:795 -->")) &&
        (harness.issues.find(item => item.number === 795)?.labels ?? []).some((label: any) =>
          (typeof label === "string" ? label : label.name) === "bridge-rejected"
        ),
      "expected rejection result and lifecycle label",
      8_000,
      () => harness.diagnostics(child!)
    );
    const body = commentBodies(harness, 795).find(item => item.includes("<!-- bridge-result:795 -->")) ?? "";
    const payloadText = body.slice(body.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim();
    const result = JSON.parse(payloadText) as { ok: boolean; outcome?: string; executionState?: string; phase?: string };
    assert.equal(result.ok, false);
    assert.equal(result.outcome, "expected-rejection");
    assert.equal(result.executionState, "expected-rejection");
    assert.equal(result.phase, "envelope-validation");
    assert.ok((harness.issues.find(item => item.number === 795)?.labels ?? []).some((label: any) =>
      (typeof label === "string" ? label : label.name) === "bridge-rejected"
    ));
    assert.equal(commentBodies(harness, 795).some(body => body.includes("bridge-started:expected-rejection-task")), false);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("durable queued state removes stale lifecycle labels without scheduling untrusted work", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-label-reconcile-"));
  const args = {
    assignmentId: "queued-label-reconcile",
    assignmentRevision: 1,
    expectedWorkspaceRoot: workspace,
    objective: "Verify lifecycle labels are reconciled from durable state",
    guidelines: ["Do not execute work from an unauthorized actor"],
    steps: [{ id: "inspect", instruction: "Inspect the workspace status.", operation: "workspace.status", args: {} }]
  };
  const task = { taskId: "queued-label-task", operation: "assignment.execute", args };
  const issue = makeIssue(1002, taskBody(task.taskId, task.operation, args));
  issue.user = { login: "untrusted-contributor" };
  issue.labels.push({ name: "bridge-blocked" });
  const durable = makeDurableAssignment({
    assignmentId: args.assignmentId,
    issueNumber: 1002,
    taskId: task.taskId,
    dependsOn: [],
    planSha256: assignmentPlanFingerprint(task),
    expectedWorkspaceRoot: workspace,
    envelopeRevision: 1
  });
  const seed: MockComment = {
    id: 1200,
    user: { login: "King23Melo" },
    body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(durable)}`
  };
  const harness = new AgentHarness([issue], new Map([[1002, [seed]]]));
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => !issue.labels.some(label => label.name === "bridge-blocked"),
      "stale queued lifecycle label removal",
      8_000,
      () => harness.diagnostics(child!)
    );
    assert.ok(issue.labels.some(label => label.name === "bridge-task"));
    assert.equal(issue.labels.some(label => label.name.startsWith("bridge-") && label.name !== "bridge-task"), false);
    assert.equal(commentBodies(harness, 1002).some(body => body.includes("bridge-started:queued-label-task")), false);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("durable accepted state retries lifecycle-label reconciliation after a transient GitHub failure", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-label-retry-"));
  const args = {
    assignmentId: "accepted-label-retry",
    assignmentRevision: 1,
    expectedWorkspaceRoot: workspace,
    objective: "Verify durable state repairs labels after a transient API failure",
    guidelines: ["Do not execute work from an unauthorized actor"],
    steps: [{ id: "inspect", instruction: "Inspect the workspace status.", operation: "workspace.status", args: {} }]
  };
  const task = { taskId: "accepted-label-task", operation: "assignment.execute", args };
  const issue = makeIssue(1003, taskBody(task.taskId, task.operation, args));
  issue.user = { login: "untrusted-contributor" };
  issue.labels.push({ name: "bridge-failed" });
  const queued = makeDurableAssignment({
    assignmentId: args.assignmentId,
    issueNumber: 1003,
    taskId: task.taskId,
    dependsOn: [],
    planSha256: assignmentPlanFingerprint(task),
    expectedWorkspaceRoot: workspace,
    envelopeRevision: 1
  });
  const succeeded = transitionAssignment(queued, { state: "agent-succeeded-awaiting-review", slotHeld: false });
  const accepted = transitionAssignment(succeeded, {
    state: "lead-engineer-accepted",
    slotHeld: false,
    leadEngineer: { decision: "accepted", actor: "King23Melo", at: new Date().toISOString() }
  });
  const seed: MockComment = {
    id: 1300,
    user: { login: "King23Melo" },
    body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(accepted)}`
  };
  const harness = new AgentHarness([issue], new Map([[1003, [seed]]]));
  harness.failNextLabelWrites(1003, 1);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => issue.labels.some(label => label.name === "bridge-complete") && harness.remainingLabelWriteFailures === 0,
      "durable accepted-state label reconciliation retry",
      8_000,
      () => harness.diagnostics(child!)
    );
    assert.equal(issue.labels.some(label => label.name === "bridge-failed"), false);
    assert.equal(commentBodies(harness, 1003).some(body => body.includes("bridge-started:accepted-label-task")), false);
    assert.equal(harness.requests.filter(request => request.startsWith("PATCH ") && request.includes("/issues/1003")).length >= 2, true);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("completed assignment report includes immutable plan and Git/validation evidence", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-evidence-integration-"));
  const args = {
    assignmentId: "evidence-assignment",
    objective: "Produce a structured completion evidence record",
    guidelines: ["Do not modify workspace files"],
    steps: [{ id: "inspect", instruction: "List workspace root", operation: "workspace.list", args: { directory: "." } }]
  };
  const issue = makeIssue(791, taskBody("evidence-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, 791).some(body => body.includes("<!-- bridge-assignment-report:evidence-task -->")),
      "assignment evidence report",
      8_000,
      () => harness.diagnostics(child!)
    );
    const body = commentBodies(harness, 791).find(item => item.includes("<!-- bridge-assignment-report:evidence-task -->")) ?? "";
    const payloadText = body.slice(body.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim();
    const report = JSON.parse(payloadText) as Record<string, any>;
    assert.equal(report.evidenceVersion, 1);
    assert.match(report.planSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(report.completedStepIds, ["inspect"]);
    assert.equal(report.gitEvidence.comparisonAvailable, false, "non-Git workspace is reported honestly");
    assert.equal(report.gitEvidence.before.available, false);
    assert.equal(report.gitEvidence.after.available, false);
    assert.equal(report.completed[0].id, "inspect");
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard snapshot preserves canonical workspace identity and exposes completed checkpoint state", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-dashboard-integration-"));
  const args = {
    assignmentId: "dashboard-assignment",
    expectedWorkspaceRoot: workspace,
    assignmentRevision: 1,
    objective: "Publish dashboard progress evidence",
    guidelines: ["Perform only the supplied read-only status step"],
    steps: [{ id: "inspect", instruction: "List the workspace root", operation: "workspace.list", args: { directory: "." } }]
  };
  const issue = makeIssue(793, taskBody("dashboard-task", "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  let stdout = "";
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    await waitFor(
      () => stdout.split(/\r?\n/).some(line => {
        if (!line.includes('"type":"dashboard_snapshot"')) return false;
        try {
          const snapshot = JSON.parse(line);
          return snapshot.assignments?.some((assignment: any) =>
            assignment.assignmentId === "dashboard-assignment" &&
            assignment.state === "agent-succeeded-awaiting-review"
          );
        } catch { return false; }
      }),
      "completed assignment dashboard snapshot",
      10_000,
      () => harness.diagnostics(child!)
    );
    const snapshotLine = stdout.split(/\r?\n/).filter(line => line.includes('"type":"dashboard_snapshot"')).at(-1);
    assert.ok(snapshotLine);
    const snapshot = JSON.parse(snapshotLine) as {
      workspaceRoot: string; maxSlots: number; occupiedSlots: number;
      assignments: Array<{ assignmentId: string; checkpoint: number; totalSteps: number; slotHeld: boolean }>
    };
    assert.equal(snapshot.workspaceRoot, await realpath(workspace));
    assert.equal(snapshot.maxSlots, 2);
    assert.ok(snapshot.occupiedSlots >= 0 && snapshot.occupiedSlots <= 2);
    const assignment = snapshot.assignments.find(item => item.assignmentId === "dashboard-assignment");
    assert.ok(assignment);
    assert.equal(assignment.checkpoint, 1);
    assert.equal(assignment.totalSteps, 1);
    assert.equal(assignment.slotHeld, false);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});






test("Arvelo M0/A0 gate rejection before assignment start is reported as an expected rejection", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-arvelo-preflight-rejection-"));
  execFileSync("git", ["init"], { cwd: workspace, windowsHide: true });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/ketoecrafts/Arvelo-testing.git"], { cwd: workspace, windowsHide: true });
  const canonicalRoot = await realpath(workspace);
  const taskId = "arvelo-preflight-rejection-task";
  const issue = makeIssue(1013, taskBody(taskId, "assignment.execute", {
    assignmentId: "arvelo-preflight-rejection",
    assignmentRevision: 1,
    expectedWorkspaceRoot: canonicalRoot,
    objective: "Verify an unaccepted Arvelo workspace is rejected before assignment start.",
    guidelines: ["Do not execute any operation before M0/A0 acceptance."],
    steps: [{ id: "must-not-run", instruction: "This operation must never run.", operation: "workspace.create", args: { path: "must-not-run.txt", content: "blocked" } }]
  }));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace, undefined, {
      BRIDGE_ARVELO_GATE_REQUIRED: "1",
      BRIDGE_ARVELO_GATE_ACCEPTED: "0",
      BRIDGE_ARVELO_GATE_WORKSPACE_ROOT: canonicalRoot
    });
    await waitFor(
      () => commentBodies(harness, issue.number).some(body => body.includes(`<!-- bridge-result:${taskId} -->`)),
      "Arvelo M0/A0 expected rejection result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const resultBody = commentBodies(harness, issue.number).find(body => body.includes(`<!-- bridge-result:${taskId} -->`))!;
    const result = JSON.parse(resultBody.slice(resultBody.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(result.ok, false);
    assert.equal(result.outcome, "expected-rejection");
    assert.equal(result.executionState, "expected-rejection");
    assert.equal(result.phase, "arvelo-m0-a0-preflight");
    assert.match(result.error, /M0\/A0 execution gate blocked/);
    assert.equal(commentBodies(harness, issue.number).some(body => body.includes(`bridge-started:${taskId}`)), false);
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(path.join(workspace, "must-not-run.txt"))));
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("accepted Arvelo M0/A0 gate fails closed if Git repository identity disappears", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-arvelo-missing-git-"));
  const canonicalRoot = await realpath(workspace);
  const taskId = "arvelo-missing-git-task";
  const args = {
    assignmentId: "arvelo-missing-git",
    assignmentRevision: 1,
    expectedWorkspaceRoot: canonicalRoot,
    objective: "Verify accepted Arvelo gate rejects a workspace whose Git identity is unavailable.",
    guidelines: ["Do not execute when the accepted repository identity cannot be verified."],
    steps: [{ id: "status", instruction: "Read workspace status.", operation: "workspace.status", args: {} }]
  };
  const issue = makeIssue(1012, taskBody(taskId, "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace, undefined, {
      BRIDGE_ARVELO_GATE_ACCEPTED: "1",
      BRIDGE_ARVELO_GATE_REQUIRED: "1",
      BRIDGE_ARVELO_GATE_WORKSPACE_ROOT: canonicalRoot
    });
    await waitFor(
      () => commentBodies(harness, issue.number).some(body => body.includes(`<!-- bridge-result:${taskId} -->`)),
      "missing Arvelo Git identity rejection",
      8_000,
      () => harness.diagnostics(child!)
    );
    const resultBody = commentBodies(harness, issue.number).find(body => body.includes(`<!-- bridge-result:${taskId} -->`))!;
    const result = JSON.parse(resultBody.slice(resultBody.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(result.ok, false);
    assert.match(JSON.stringify(result), /no longer a verifiable Git repository/i);
    assert.equal(commentBodies(harness, issue.number).some(body => body.includes(`bridge-step-started:${taskId}:status`)), false);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});


test("Arvelo M0/A0 gate is revalidated between assignment steps when the origin changes", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-arvelo-live-gate-"));
  execFileSync("git", ["init"], { cwd: workspace, windowsHide: true });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/ketoecrafts/Arvelo-testing.git"], { cwd: workspace, windowsHide: true });
  const canonicalRoot = await realpath(workspace);
  const args = {
    assignmentId: "arvelo-live-gate",
    assignmentRevision: 1,
    expectedWorkspaceRoot: canonicalRoot,
    objective: "Verify M0/A0 is rechecked before every atomic step.",
    guidelines: ["The second step must not run after the repository origin changes."],
    steps: [
      { id: "initial-status", instruction: "Read repository status.", operation: "workspace.status", args: {} },
      { id: "must-not-create", instruction: "This write must be blocked after origin drift.", operation: "workspace.create", args: { path: "m0-gate-must-block.txt", content: "must not exist" } }
    ]
  };
  const taskId = "arvelo-live-gate-task";
  const issue = makeIssue(1011, taskBody(taskId, "assignment.execute", args));
  const harness = new AgentHarness([issue]);
  const releaseSecondStep = harness.pauseComment(issue.number, `bridge-step-started:${taskId}:must-not-create`);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace, undefined, {
      BRIDGE_ARVELO_GATE_ACCEPTED: "1",
      BRIDGE_ARVELO_GATE_REQUIRED: "1",
      BRIDGE_ARVELO_GATE_WORKSPACE_ROOT: canonicalRoot
    });
    await waitFor(
      () => harness.isPauseReached,
      "second Arvelo assignment step boundary",
      8_000,
      () => harness.diagnostics(child!)
    );
    execFileSync("git", ["remote", "set-url", "origin", "https://github.com/melusin90-pixel/Arvelo.git"], { cwd: workspace, windowsHide: true });
    releaseSecondStep();
    await waitFor(
      () => commentBodies(harness, issue.number).some(body => body.includes(`<!-- bridge-result:${taskId} -->`)),
      "M0/A0 origin-drift rejection result",
      8_000,
      () => harness.diagnostics(child!)
    );
    await assert.rejects(import("node:fs/promises").then(fs => fs.access(path.join(workspace, "m0-gate-must-block.txt"))));
    const resultBody = commentBodies(harness, issue.number).find(body => body.includes(`<!-- bridge-result:${taskId} -->`))!;
    const result = JSON.parse(resultBody.slice(resultBody.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(result.ok, false);
    assert.match(JSON.stringify(result), /production repository.*prohibited/i);
  } finally {
    releaseSecondStep();
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});


test("restart reconciles a verified completion report before treating the assignment as interrupted", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-finalize-recovery-"));
  const args = {
    assignmentId: "finalize-recovery",
    assignmentRevision: 1,
    expectedWorkspaceRoot: workspace,
    objective: "Recover terminal evidence after a crash between report and lifecycle persistence",
    guidelines: ["Do not replay completed work"],
    steps: [{ id: "already-completed", instruction: "This step is already durably checkpointed", operation: "workspace.list", args: { directory: "." } }]
  };
  const task = { taskId: "finalize-recovery-task", operation: "assignment.execute", args };
  const issue = makeIssue(1010, taskBody(task.taskId, task.operation, args));
  const base = makeDurableAssignment({
    assignmentId: args.assignmentId,
    issueNumber: issue.number,
    taskId: task.taskId,
    dependsOn: [],
    planSha256: assignmentPlanFingerprint(task),
    expectedWorkspaceRoot: workspace,
    envelopeRevision: 1
  });
  const running = transitionAssignment(base, {
    state: "running",
    slotHeld: true,
    startedAt: new Date().toISOString(),
    completedStepIds: ["already-completed"],
    nextStepIndex: 1
  });
  const report = {
    status: "completed",
    taskId: task.taskId,
    assignmentId: args.assignmentId,
    workspaceRoot: await realpath(workspace),
    assignmentRevision: 1,
    operation: "assignment.execute",
    checkpoint: 1,
    executionState: "agent-succeeded-awaiting-review",
    evidenceVersion: 1,
    planSha256: assignmentPlanFingerprint(task),
    completedStepIds: ["already-completed"],
    completed: [{ id: "already-completed", operation: "workspace.list", result: { entries: [] } }]
  };
  const seeded = new Map<number, MockComment[]>([[issue.number, [
    { id: 1500, user: { login: "King23Melo" }, body: `<!-- bridge-assignment-state:v1 -->\n${JSON.stringify(running)}` },
    { id: 1501, user: { login: "King23Melo" }, body: `<!-- bridge-assignment-report:${task.taskId} -->\nMqaphi result:\n\n${JSON.stringify(report)}` }
  ]]]);
  const harness = new AgentHarness([issue], seeded);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(
      () => commentBodies(harness, issue.number).some(body => body.includes(`<!-- bridge-result:${task.taskId} -->`)),
      "reconciled terminal assignment result",
      8_000,
      () => harness.diagnostics(child!)
    );
    const states = commentBodies(harness, issue.number)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    assert.equal(states.at(-1).state, "agent-succeeded-awaiting-review");
    assert.equal(states.at(-1).slotHeld, false);
    assert.equal(commentBodies(harness, issue.number).some(body => body.includes("bridge-step-started:")), false,
      "a verified completed step must never be replayed after restart");
    const result = commentBodies(harness, issue.number).find(body => body.includes(`<!-- bridge-result:${task.taskId} -->`))!;
    const payload = JSON.parse(result.slice(result.indexOf("Mqaphi result:") + "Mqaphi result:".length).trim());
    assert.equal(payload.ok, true);
    assert.equal(payload.executionState, "agent-succeeded-awaiting-review");
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
