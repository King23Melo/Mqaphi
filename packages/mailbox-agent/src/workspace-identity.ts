import { realpath } from "node:fs/promises";
import path from "node:path";

function comparable(value: string): string {
  const normalized = path.normalize(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Bind an assignment to both the process-configured root and the workspace
 * currently selected by the VS Code extension. realpath prevents aliases and
 * symlinks from making two different roots appear equivalent.
 */
export async function assertWorkspaceIdentity(
  expectedWorkspaceRoot: string,
  configuredWorkspaceRoot: string,
  activeWorkspaceRoot: string | undefined
): Promise<string> {
  if (!activeWorkspaceRoot) {
    throw new Error("Workspace identity unavailable: VS Code has no single active workspace root.");
  }

  let expected: string;
  let configured: string;
  let active: string;
  try {
    [expected, configured, active] = await Promise.all([
      realpath(expectedWorkspaceRoot),
      realpath(configuredWorkspaceRoot),
      realpath(activeWorkspaceRoot)
    ]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown path resolution error";
    throw new Error(`Workspace identity could not be verified: ${detail}`);
  }

  if (comparable(expected) !== comparable(configured)) {
    throw new Error(`Workspace identity mismatch: assignment expects "${expected}", but this Mqaphi process is bound to "${configured}". No operation was executed.`);
  }
  if (comparable(expected) !== comparable(active)) {
    throw new Error(`Workspace identity mismatch: assignment expects "${expected}", but VS Code currently selects "${active}". No operation was executed.`);
  }
  return expected;
}
