import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assignmentPlanFingerprint, makeDurableAssignment, transitionAssignment } from "./assignment-lifecycle.js";

const repo = "King23Melo/chatgpt-vscode-bridge";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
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

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.endpoint);
    this.requests.push(`${request.method} ${url.pathname}`);
    if (request.method === "POST" && /\/repos\/[^/]+\/labels$/.test(url.pathname)) {
      await readBody(request); json(response, 201, { name: "bridge-task" }); return;
    }
    if (request.method === "GET" && url.pathname === `/repos/${repo}/issues`) {
      json(response, 200, this.issues); return;
    }
    const issueMatch = url.pathname.match(new RegExp(`^/repos/${repo}/issues/(\\d+)$`));
    if (issueMatch && request.method === "PATCH") {
      const number = Number(issueMatch[1]);
      const update = await readBody(request);
      const issue = this.issues.find(item => item.number === number);
      if (issue && Array.isArray(update.labels)) issue.labels = update.labels.map((name: string) => ({ name }));
      json(response, 200, issue ?? {}); return;
    }
    const commentsMatch = url.pathname.match(new RegExp(`^/repos/${repo}/issues/(\\d+)/comments$`));
    if (commentsMatch) {
      const number = Number(commentsMatch[1]);
      const list = this.comments.get(number) ?? [];
      if (request.method === "GET") { json(response, 200, list); return; }
      if (request.method === "POST") {
        const body = await readBody(request);
        const comment = { id: this.nextCommentId++, user: { login: "King23Melo" }, body: String(body.body ?? "") };
        list.push(comment);
        this.comments.set(number, list);
        json(response, 201, comment); return;
      }
    }
    json(response, 404, { message: `Unhandled mock route ${request.method} ${url.pathname}` });
  }

  spawnAgent(workspace: string): ChildProcess {
    return spawn(process.execPath, ["--import", "tsx", agentEntry], {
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
        GITHUB_TOKEN: "integration-test-token"
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
  }
}

async function waitFor(predicate: () => boolean, description: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

function makeIssue(number: number, body: string): MockIssue {
  return { number, body, user: { login: "King23Melo" }, labels: [{ name: "bridge-task" }] };
}

function commentBodies(harness: AgentHarness, number: number): string[] {
  return (harness.comments.get(number) ?? []).map(comment => comment.body);
}

async function stopAgent(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([once(child, "exit"), new Promise((_, reject) => setTimeout(() => reject(new Error("Agent did not shut down within 5 seconds.")), 5_000))]);
}

test("actual mailbox-agent process polls a local API and completes a read-only task", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "bridge-agent-integration-"));
  const issue = makeIssue(701, taskBody("integration-list", "workspace.list", { directory: "." }));
  const harness = new AgentHarness([issue]);
  let child: ChildProcess | undefined;
  try {
    await harness.start();
    child = harness.spawnAgent(workspace);
    await waitFor(() => commentBodies(harness, 701).some(body => body.includes("<!-- bridge-result:integration-list -->")), "agent result comment");
    const result = commentBodies(harness, 701).find(body => body.includes("<!-- bridge-result:integration-list -->")) ?? "";
    assert.match(result, /"ok":true/);
    assert.ok(harness.requests.some(request => request.startsWith("GET ") && request.includes("/issues")));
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
    await waitFor(() => commentBodies(harness, 702).filter(body => body.includes("<!-- bridge-assignment-state:v1 -->")).length > 1, "recovered durable assignment state");
    const states = commentBodies(harness, 702)
      .filter(body => body.includes("<!-- bridge-assignment-state:v1 -->"))
      .map(body => JSON.parse(body.slice(body.indexOf("-->") + 3).trim()));
    const latest = states[states.length - 1];
    assert.equal(latest.state, "failed-awaiting-resolution");
    assert.equal(latest.slotHeld, true);
    assert.equal(latest.nextStepIndex, 0);
    assert.deepEqual(latest.completedStepIds, []);
    await new Promise(resolve => setTimeout(resolve, 150));
    const bodies = commentBodies(harness, 702);
    assert.equal(bodies.some(body => body.includes("<!-- bridge-started:restart-task -->")), false);
    assert.equal(bodies.some(body => body.includes("<!-- bridge-result:restart-task -->")), false);
  } finally {
    if (child) await stopAgent(child);
    await harness.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
