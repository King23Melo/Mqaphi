export interface BridgeTask {
  taskId: string;
  operation: string;
  args: Record<string, unknown>;
}

const ALLOWED_OPERATIONS = new Set([
  "workspace.status", "workspace.list", "workspace.read", "workspace.search", "workspace.validate", "workspace.create", "workspace.write", "workspace.restore",
  "git.diff", "git.create_branch", "git.commit", "git.push", "assignment.execute"
]);
const ASSIGNMENT_STEP_OPERATIONS = new Set([...ALLOWED_OPERATIONS].filter(operation => operation !== "assignment.execute"));

function validateAssignment(args: Record<string, unknown>): void {
  if (typeof args.objective !== "string" || !args.objective.trim() || args.objective.length > 500) {
    throw new Error("Assignment objective must be 1–500 characters.");
  }
  if (!Array.isArray(args.guidelines) || args.guidelines.length < 1 || args.guidelines.length > 20 ||
      !args.guidelines.every(item => typeof item === "string" && item.trim().length > 0 && item.length <= 1000)) {
    throw new Error("Assignments require 1–20 explicit guidelines, each no longer than 1000 characters.");
  }
  if (args.assignmentId !== undefined && (typeof args.assignmentId !== "string" || !/^[A-Za-z0-9._-]{1,80}$/.test(args.assignmentId))) {
    throw new Error("Assignment ID must be a valid 1–80 character identifier.");
  }
  if (args.dependsOn !== undefined && (!Array.isArray(args.dependsOn) || args.dependsOn.length > 50 ||
      !args.dependsOn.every(id => typeof id === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(id)) ||
      new Set(args.dependsOn).size !== args.dependsOn.length)) {
    throw new Error("Assignment dependencies must be a unique list of at most 50 valid assignment IDs.");
  }
  if (Array.isArray(args.dependsOn) && args.dependsOn.includes(args.assignmentId)) {
    throw new Error("An assignment cannot depend on itself.");
  }
  if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > 20) {
    throw new Error("Assignments require 1–20 explicit sequential steps.");
  }
  const ids = new Set<string>();
  for (const raw of args.steps) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Each assignment step must be an object.");
    const step = raw as Record<string, unknown>;
    if (typeof step.id !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(step.id) || ids.has(step.id)) {
      throw new Error("Assignment step IDs must be unique and use safe characters.");
    }
    ids.add(step.id);
    if (typeof step.instruction !== "string" || !step.instruction.trim() || step.instruction.length > 1000) {
      throw new Error("Each assignment step requires an explicit instruction of at most 1000 characters.");
    }
    if (typeof step.operation !== "string" || !ASSIGNMENT_STEP_OPERATIONS.has(step.operation)) {
      throw new Error("Assignment steps must use an explicitly supported atomic operation; nested assignments are prohibited.");
    }
    if (!step.args || typeof step.args !== "object" || Array.isArray(step.args)) {
      throw new Error("Each assignment step requires an argument object.");
    }
  }
}

export function parseTask(body: string | null): BridgeTask {
  if (!body) throw new Error("Task issue body is empty.");
  const match = body.match(/<!-- the-bridge-task:v1 -->\s*([\s\S]+)/);
  const json = match?.[1];
  if (!json) throw new Error("Missing task envelope marker.");
  const data = JSON.parse(json) as Record<string, unknown>;
  if (data.schemaVersion !== 1 || typeof data.taskId !== "string" ||
      !/^[A-Za-z0-9._-]{1,80}$/.test(data.taskId) ||
      typeof data.operation !== "string" || !ALLOWED_OPERATIONS.has(data.operation) ||
      !data.args || typeof data.args !== "object" || Array.isArray(data.args)) {
    throw new Error("Invalid or unsupported task envelope.");
  }
  const args = data.args as Record<string, unknown>;
  if (JSON.stringify(args).length > 50_000) throw new Error("Task arguments exceed the 50 KB limit.");
  if (data.operation === "assignment.execute") validateAssignment(args);
  return { taskId: data.taskId, operation: data.operation, args };
}

export function isAuthorizedActor(actual: string | undefined, expected: string): boolean {
  return typeof actual === "string" && actual.toLowerCase() === expected.toLowerCase();
}
