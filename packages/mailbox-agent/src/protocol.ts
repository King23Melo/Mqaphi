export interface BridgeTask {
  taskId: string;
  operation: string;
  args: Record<string, unknown>;
}

const ALLOWED_OPERATIONS = new Set([
  "workspace.status", "workspace.list", "workspace.read", "workspace.search", "workspace.validate", "workspace.write",
  "git.diff", "git.create_branch", "git.commit", "git.push"
]);

export function parseTask(body: string | null): BridgeTask {
  if (!body) throw new Error("Task issue body is empty.");
  const match = body.match(/<!-- the-bridge-task:v1 -->\\s*([\\s\\S]+)/);
  const json = match?.[1];
  if (!json) throw new Error("Missing task envelope marker.");
  const data = JSON.parse(json) as Record<string, unknown>;
  if (data.schemaVersion !== 1 || typeof data.taskId !== "string" ||
      !/^[A-Za-z0-9._-]{1,80}$/.test(data.taskId) ||
      typeof data.operation !== "string" || !ALLOWED_OPERATIONS.has(data.operation) ||
      !data.args || typeof data.args !== "object" || Array.isArray(data.args)) {
    throw new Error("Invalid or unsupported task envelope.");
  }
  if (JSON.stringify(data.args).length > 50_000) throw new Error("Task arguments exceed the 50 KB limit.");
  return { taskId: data.taskId, operation: data.operation, args: data.args as Record<string, unknown> };
}

export function isAuthorizedActor(actual: string | undefined, expected: string): boolean {
  return typeof actual === "string" && actual.toLowerCase() === expected.toLowerCase();
}
