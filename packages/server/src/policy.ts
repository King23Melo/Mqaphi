import path from "node:path";
import { realpath, stat } from "node:fs/promises";

export class PolicyError extends Error {
  constructor(message: string) { super(message); this.name = "PolicyError"; }
}

const BLOCKED_DIRECTORIES = new Set([".git", "node_modules", ".ssh", ".aws", ".azure", ".config", "secrets", "credentials"]);
const BLOCKED_FILES = new Set([".npmrc", ".pypirc", ".netrc", ".git-credentials", "credentials.json", "secrets.json", "id_rsa", "id_ed25519", "id_ecdsa"]);

export function assertSafePath(relativePath: string): void {
  const segments = relativePath.replaceAll("\\", "/").split("/").filter(Boolean);
  for (const segment of segments) {
    const name = segment.toLowerCase();
    if (BLOCKED_DIRECTORIES.has(name) || BLOCKED_FILES.has(name) || name.startsWith(".env") ||
        name.endsWith(".pem") || name.endsWith(".key") || name.endsWith(".p12") || name.endsWith(".pfx")) {
      throw new PolicyError("Protected or sensitive files and directories cannot be accessed.");
    }
  }
}

export async function resolveWorkspacePath(root: string, requested: string): Promise<string> {
  if (!requested || requested.includes(String.fromCharCode(0))) throw new PolicyError("A valid relative path is required.");
  if (path.isAbsolute(requested)) throw new PolicyError("Absolute paths are not permitted.");
  assertSafePath(requested);
  const canonicalRoot = await realpath(root);
  const candidate = path.resolve(canonicalRoot, requested);
  const relative = path.relative(canonicalRoot, candidate);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new PolicyError("Path escapes the configured workspace.");
  }
  let canonicalCandidate: string;
  try { canonicalCandidate = await realpath(candidate); }
  catch { throw new PolicyError("Path does not exist."); }
  const canonicalRelative = path.relative(canonicalRoot, canonicalCandidate);
  if (canonicalRelative.startsWith("..") || path.isAbsolute(canonicalRelative)) {
    throw new PolicyError("Symlink target escapes the configured workspace.");
  }
  assertSafePath(canonicalRelative);
  const info = await stat(canonicalCandidate);
  if (!info.isFile()) throw new PolicyError("Only regular files can be read.");
  return canonicalCandidate;
}

export function assertAllowedValidationScript(script: string): "typecheck" | "test" | "validate" {
  if (script === "typecheck" || script === "test" || script === "validate") return script;
  throw new PolicyError("Only typecheck, test, or validate are allowed.");
}
