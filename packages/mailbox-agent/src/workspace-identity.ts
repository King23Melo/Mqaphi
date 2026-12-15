import { realpath, stat } from "node:fs/promises";
import path from "node:path";

function comparable(value: string): string {
  const normalized = path.normalize(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function canonicalWorkspaceDirectory(value: string, label: string): Promise<string> {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Workspace identity could not be verified: ${label} is missing.`);
  }
  let canonical: string;
  try {
    canonical = await realpath(value);
    const info = await stat(canonical);
    if (!info.isDirectory()) {
      throw new Error(`${label} is not a directory.`);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown path resolution error";
    throw new Error(`Workspace identity could not be verified: ${label}: ${detail}`);
  }
  return canonical;
}

/**
 * Bind an assignment to both the process-configured root and the workspace
 * currently selected by the VS Code extension. realpath prevents aliases and
 * symlinks from making two different roots appear equivalent. Each binding
 * must resolve to an existing directory; a file path is never a workspace.
 */
export async function assertWorkspaceIdentity(
  expectedWorkspaceRoot: string,
  configuredWorkspaceRoot: string,
  activeWorkspaceRoot: string | undefined
): Promise<string> {
  if (!activeWorkspaceRoot) {
    throw new Error("Workspace identity unavailable: VS Code has no single active workspace root.");
  }

  const [expected, configured, active] = await Promise.all([
    canonicalWorkspaceDirectory(expectedWorkspaceRoot, "assignment expected root"),
    canonicalWorkspaceDirectory(configuredWorkspaceRoot, "Mqaphi configured root"),
    canonicalWorkspaceDirectory(activeWorkspaceRoot, "VS Code active root")
  ]);

  if (comparable(expected) !== comparable(configured)) {
    throw new Error(`Workspace identity mismatch: assignment expects "${expected}", but this Mqaphi process is bound to "${configured}". No operation was executed.`);
  }
  if (comparable(expected) !== comparable(active)) {
    throw new Error(`Workspace identity mismatch: assignment expects "${expected}", but VS Code currently selects "${active}". No operation was executed.`);
  }
  return expected;
}

/** Remove URL credentials and query material before repository metadata is reported. */
export function redactGitRemote(remote: string): string {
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

/** Return filename-only candidates; this function never opens or reads a file. */
export function findSensitiveFilenameCandidates(paths: readonly string[]): string[] {
  const pattern = /(^|[\\/])(?:\.env(?:\.[^\\/]*)?|id_(?:rsa|ed25519)|credentials?(?:\.[^\\/]*)?|secrets?(?:\.[^\\/]*)?|[^\\/]+\.(?:pem|key|p12|pfx))$/i;
  return paths.filter(value => pattern.test(value)).sort();
}
