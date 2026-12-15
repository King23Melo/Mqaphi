import test from "node:test";
import assert from "node:assert/strict";
import { parseTask, isAuthorizedActor } from "./protocol.js";

const envelope = (task: Record<string, unknown>) => {
  const normalized = { ...task };
  if (task.operation === "assignment.execute") {
    const args = { ...(task.args as Record<string, unknown>) };
    if (!Object.prototype.hasOwnProperty.call(args, "assignmentId")) args.assignmentId = `test-${String(task.taskId)}`;
    args.expectedWorkspaceRoot ??= process.cwd();
    args.assignmentRevision ??= 1;
    normalized.args = args;
  }
  return "<!-- the-bridge-task:v1 -->\n" + JSON.stringify(normalized);
};

test("parses a valid structured task envelope", () => {
  const body = envelope({ schemaVersion: 1, taskId: "status-001", operation: "workspace.status", args: {} });
  assert.deepEqual(parseTask(body), { taskId: "status-001", operation: "workspace.status", args: {} });
});

test("accepts an explicit guided assignment with ordered atomic steps", () => {
  const args = {
    objective: "Inspect and validate the application",
    guidelines: ["Do not modify files.", "Stop if a step fails."],
    steps: [
      { id: "inspect", instruction: "Read the root manifest.", operation: "workspace.read", args: { path: "package.json" } },
      { id: "status", instruction: "Report repository status.", operation: "workspace.status", args: {} }
    ]
  };
  assert.equal(parseTask(envelope({ schemaVersion: 1, taskId: "assignment-001", operation: "assignment.execute", args })).operation, "assignment.execute");
});

test("rejects assignments with missing, null, empty, or malformed assignment identifiers", () => {
  const base = {
    objective: "Validate mandatory assignment identity",
    guidelines: ["Reject invalid identity before execution."],
    steps: [{ id: "must-not-run", instruction: "Read workspace status.", operation: "workspace.status", args: {} }]
  };
  const marker = "<!-- the-bridge-task:v1 -->\\n";
  const raw = (args: Record<string, unknown>) => marker + JSON.stringify({
    schemaVersion: 1, taskId: "invalid-assignment-id", operation: "assignment.execute", args: {
      ...base, expectedWorkspaceRoot: process.cwd(), assignmentRevision: 1, ...args
    }
  });
  assert.throws(() => parseTask(marker + JSON.stringify({
    schemaVersion: 1, taskId: "missing-assignment-id", operation: "assignment.execute", args: {
      ...base, expectedWorkspaceRoot: process.cwd(), assignmentRevision: 1
    }
  })), /Assignment ID is required/);
  for (const assignmentId of [null, "", "has spaces", "x".repeat(81), "../escape", 42]) {
    assert.throws(() => parseTask(raw({ assignmentId })), /Assignment ID is required/);
  }
  assert.equal(parseTask(raw({ assignmentId: "valid.ID-123" })).args.assignmentId, "valid.ID-123");
});

test("rejects assignments without explicit steps or with nested assignments", () => {
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "assignment-002", operation: "assignment.execute",
    args: { objective: "Do work", guidelines: ["Stay in scope"], steps: [] }
  })), /1–20 explicit sequential steps/);
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "assignment-003", operation: "assignment.execute",
    args: { objective: "Do work", guidelines: ["Stay in scope"], steps: [
      { id: "nested", instruction: "Delegate again", operation: "assignment.execute", args: {} }
    ] }
  })), /nested assignments are prohibited/);
});

test("rejects unknown operations and unsafe task identifiers", () => {
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "t1", operation: "shell.exec", args: { command: "whoami" } })), /Invalid or unsupported/);
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "t1-->fake", operation: "workspace.status", args: {} })), /Invalid or unsupported/);
});

test("rejects malformed envelopes and oversized arguments", () => {
  assert.throws(() => parseTask("not a task"), /Missing task envelope/);
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "t2", operation: "workspace.write", args: { content: "x".repeat(51_000) }
  })), /50 KB limit/);
});

test("only the configured mailbox actor is accepted", () => {
  assert.equal(isAuthorizedActor("King23Melo", "King23Melo"), true);
  assert.equal(isAuthorizedActor("king23melo", "King23Melo"), true);
  assert.equal(isAuthorizedActor("another-user", "King23Melo"), false);
  assert.equal(isAuthorizedActor(undefined, "King23Melo"), false);
});


test("accepts valid dependency declarations and rejects malformed or self dependencies", () => {
  const base = { objective: "Build dependency-aware work", guidelines: ["Respect prerequisites"], steps: [
    { id: "inspect", instruction: "Inspect source.", operation: "workspace.status", args: {} }
  ] };
  assert.equal(parseTask(envelope({ schemaVersion: 1, taskId: "assignment-deps", operation: "assignment.execute", args: { ...base, assignmentId: "task-B", dependsOn: ["task-A"] } })).operation, "assignment.execute");
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "assignment-self", operation: "assignment.execute", args: { ...base, assignmentId: "task-A", dependsOn: ["task-A"] } })), /cannot depend on itself/);
  assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "assignment-bad-deps", operation: "assignment.execute", args: { ...base, dependsOn: ["bad id"] } })), /dependencies must be a unique list/);
});


test("accepts workspace.create with path and content", () => {
  const body = envelope({ schemaVersion: 1, taskId: "create-001", operation: "workspace.create", args: { path: "README.md", content: "# Bridge\n" } });
  assert.deepEqual(parseTask(body), { taskId: "create-001", operation: "workspace.create", args: { path: "README.md", content: "# Bridge\n" } });
});

test("accepts workspace.restore only with the explicit backup ID argument envelope", () => {
  const body = envelope({ schemaVersion: 1, taskId: "restore-001", operation: "workspace.restore", args: { backupId: "c9daff35-2746-43d3-a3cc-0e8a3e12df7f" } });
  assert.deepEqual(parseTask(body), { taskId: "restore-001", operation: "workspace.restore", args: { backupId: "c9daff35-2746-43d3-a3cc-0e8a3e12df7f" } });
});


test("assignment preflight rejects a malformed later step before any earlier mutation can start", () => {
  const args = {
    objective: "Apply a two-step change safely",
    guidelines: ["Validate the complete assignment before execution."],
    steps: [
      { id: "create-first", instruction: "Create the first file.", operation: "workspace.create", args: { path: "src/first.ts", content: "export const first = true;" } },
      { id: "write-second", instruction: "Update the second file.", operation: "workspace.write", args: { path: "src/second.ts", content: "export const second = true;" } }
    ]
  };
  let mutationCount = 0;
  const executeAfterPreflight = () => {
    const task = parseTask(envelope({ schemaVersion: 1, taskId: "preflight-late-invalid", operation: "assignment.execute", args }));
    for (const step of task.args.steps as Array<{ operation: string }>) {
      if (step.operation === "workspace.create" || step.operation === "workspace.write") mutationCount++;
    }
  };
  assert.throws(executeAfterPreflight, /expectedSha256 must be a 64-character/);
  assert.equal(mutationCount, 0);
});

test("assignment preflight validates operation-specific arguments for every supported step", () => {
  const base = { objective: "Validate all steps", guidelines: ["Do not mutate until preflight succeeds."] };
  const validSteps = [
    { id: "status", instruction: "Check status.", operation: "workspace.status", args: {} },
    { id: "list", instruction: "List source.", operation: "workspace.list", args: { directory: "src" } },
    { id: "read", instruction: "Read source.", operation: "workspace.read", args: { path: "src/index.ts", startLine: 1, maxLines: 50 } },
    { id: "search", instruction: "Search source.", operation: "workspace.search", args: { query: "TODO" } },
    { id: "validate", instruction: "Run tests.", operation: "workspace.validate", args: { script: "test" } },
    { id: "install", instruction: "Install project dependencies.", operation: "workspace.install", args: {} },
    { id: "build", instruction: "Build the project.", operation: "workspace.validate", args: { script: "build" } },
    { id: "create", instruction: "Create source.", operation: "workspace.create", args: { path: "src/new.ts", content: "" } },
    { id: "write", instruction: "Write source.", operation: "workspace.write", args: { path: "src/existing.ts", content: "new", expectedSha256: "a".repeat(64) } },
    { id: "restore", instruction: "Restore backup.", operation: "workspace.restore", args: { backupId: "c9daff35-2746-43d3-a3cc-0e8a3e12df7f" } },
    { id: "diff", instruction: "Review diff.", operation: "git.diff", args: {} },
    { id: "branch", instruction: "Create branch.", operation: "git.create_branch", args: { name: "work/preflight" } },
    { id: "commit", instruction: "Commit source.", operation: "git.commit", args: { paths: ["src/index.ts"], message: "Update source" } },
    { id: "push", instruction: "Push branch.", operation: "git.push", args: {} }
  ];
  assert.equal(parseTask(envelope({ schemaVersion: 1, taskId: "preflight-all-valid", operation: "assignment.execute", args: { ...base, steps: validSteps } })).operation, "assignment.execute");
});

test("assignment preflight rejects unsafe paths and invalid operation arguments in later steps", () => {
  const base = { objective: "Reject unsafe late steps", guidelines: ["Preflight all steps."] };
  const invalidCases = [
    { operation: "workspace.read", args: { path: "../outside.txt" }, expected: /Path traversal/ },
    { operation: "workspace.list", args: { directory: "../outside" }, expected: /Path traversal/ },
    { operation: "workspace.validate", args: { script: "deploy && whoami" }, expected: /safe npm script name/ },
    { operation: "git.create_branch", args: { name: "-unsafe" }, expected: /Invalid branch name/ },
    { operation: "git.commit", args: { paths: [".env"], message: "Commit secret" }, expected: /Protected or sensitive/ }
  ];
  for (const [index, item] of invalidCases.entries()) {
    const steps = [
      { id: "safe-first", instruction: "Would mutate first.", operation: "workspace.create", args: { path: "src/first.ts", content: "safe" } },
      { id: `invalid-${index}`, instruction: "Invalid later operation.", operation: item.operation, args: item.args }
    ];
    assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: `preflight-invalid-${index}`, operation: "assignment.execute", args: { ...base, steps } })), item.expected);
  }
});


test("accepts safe project-specific npm script names and rejects shell fragments", () => {
  const valid = envelope({ schemaVersion: 1, taskId: "script-valid", operation: "workspace.validate", args: { script: "test:smoke" } });
  assert.equal(parseTask(valid).operation, "workspace.validate");
  const unsafe = envelope({ schemaVersion: 1, taskId: "script-unsafe", operation: "workspace.validate", args: { script: "test:smoke && whoami" } });
  assert.throws(() => parseTask(unsafe), /safe npm script name/);
});

test("assignment envelopes require an explicit absolute workspace root and positive revision", () => {
  const args = {
    objective: "Inspect the assigned workspace",
    guidelines: ["Do not leave the selected workspace"],
    steps: [{ id: "inspect", instruction: "Inspect workspace", operation: "workspace.status", args: {} }]
  };
  const marker = "<!-- the-bridge-task:v1 -->\n";
  assert.throws(() => parseTask(marker + JSON.stringify({
    schemaVersion: 1, taskId: "missing-root", operation: "assignment.execute", args
  })), /expectedWorkspaceRoot must be an explicit absolute workspace path/);
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "bad-revision", operation: "assignment.execute",
    args: { ...args, expectedWorkspaceRoot: process.cwd(), assignmentRevision: 0 }
  })), /assignmentRevision must be a positive safe integer/);
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "relative-root", operation: "assignment.execute",
    args: { ...args, expectedWorkspaceRoot: "Arvelo", assignmentRevision: 1 }
  })), /expectedWorkspaceRoot must be an explicit absolute workspace path/);
});

test("reports invalid JSON and rejects common non-actionable assignment instructions", () => {
  assert.throws(() => parseTask("<!-- the-bridge-task:v1 -->\n{not-json"), /Task envelope contains invalid JSON/);
  assert.throws(() => parseTask(envelope({
    schemaVersion: 1, taskId: "ambiguous-step", operation: "assignment.execute",
    args: {
      expectedWorkspaceRoot: process.cwd(),
      assignmentRevision: 1,
      objective: "Inspect this workspace",
      guidelines: ["Stay in scope"],
      steps: [{ id: "vague", instruction: "Do whatever is needed.", operation: "workspace.status", args: {} }]
    }
  })), /ambiguous or non-actionable instructions/);
});


test("accepts read-only workspace recovery inventory operation", () => {
  const task = envelope({
    schemaVersion: 1,
    taskId: "workspace-backup-inventory",
    operation: "workspace.backups",
    args: {}
  });
  assert.deepEqual(parseTask(task), {
    taskId: "workspace-backup-inventory",
    operation: "workspace.backups",
    args: {}
  });
});

test("accepts read-only workspace diagnostics as an atomic operation", () => {
  const task = envelope({
    schemaVersion: 1,
    taskId: "health-diagnostics",
    operation: "workspace.diagnostics",
    args: {}
  });
  assert.deepEqual(parseTask(task), {
    taskId: "health-diagnostics",
    operation: "workspace.diagnostics",
    args: {}
  });
});

test("accepts read-only isolated workspace qualification status", () => {
  const body = envelope({ schemaVersion: 1, taskId: "isolation-status-001", operation: "workspace.isolation.status", args: {} });
  assert.deepEqual(parseTask(body), { taskId: "isolation-status-001", operation: "workspace.isolation.status", args: {} });
});


test("checkpoint pause directive is rejected outside test mode and must precede a remaining step", () => {
  const prior = process.env.BRIDGE_TEST_MODE;
  const args = {
    assignmentId: "test-pause",
    objective: "Exercise deterministic restart recovery",
    guidelines: ["Use only in isolated tests"],
    testPauseAfterCheckpoint: 1,
    steps: [
      { id: "first", instruction: "Inspect the workspace", operation: "workspace.status", args: {} },
      { id: "second", instruction: "List the workspace", operation: "workspace.list", args: { directory: "." } }
    ]
  };
  try {
    delete process.env.BRIDGE_TEST_MODE;
    assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "pause-guard", operation: "assignment.execute", args })), /only.*BRIDGE_TEST_MODE=1/);
    process.env.BRIDGE_TEST_MODE = "1";
    assert.equal(parseTask(envelope({ schemaVersion: 1, taskId: "pause-guard", operation: "assignment.execute", args })).args.testPauseAfterCheckpoint, 1);
    assert.throws(() => parseTask(envelope({ schemaVersion: 1, taskId: "pause-last", operation: "assignment.execute", args: { ...args, testPauseAfterCheckpoint: 2 } })), /before the final assignment step/);
  } finally {
    if (prior === undefined) delete process.env.BRIDGE_TEST_MODE;
    else process.env.BRIDGE_TEST_MODE = prior;
  }
});


test("rejects malformed task JSON with a controlled parser diagnostic", () => {
  const malformed = [
    "This is not JSON.",
    "{ \"schemaVersion\": 1, \"taskId\": \"bad-json\", \"operation\": \"workspace.status\", \"args\": {}, }",
    "{ \"schemaVersion\": 1, \"taskId\": \"bad-json\", \"operation\": \"workspace.status\", \"args\": { \"directory\": \"unterminated }"
  ];
  for (const json of malformed) {
    assert.throws(
      () => parseTask("<!-- the-bridge-task:v1 -->\n" + json),
      /Task envelope contains invalid JSON/
    );
  }
});

test("accepts escaped quoted directory names in assignment instructions", () => {
  const body = envelope({
    schemaVersion: 1,
    taskId: "quoted-instruction",
    operation: "assignment.execute",
    args: {
      objective: "Validate a quoted path safely",
      guidelines: ["Read-only validation only."],
      steps: [{
        id: "quoted-list",
        instruction: 'Call workspace.list with directory "." exactly once.',
        operation: "workspace.list",
        args: { directory: "." }
      }]
    }
  });
  assert.equal(parseTask(body).taskId, "quoted-instruction");
});
