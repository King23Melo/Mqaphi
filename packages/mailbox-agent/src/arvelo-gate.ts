export const ARVELO_TESTING_REMOTE = "https://github.com/ketoecrafts/arvelo-testing";
export const ARVELO_PRODUCTION_REMOTE = "https://github.com/melusin90-pixel/arvelo";

export function normalizeGitRemote(value: string): string {
  return value.trim()
    .replace(/^git@github.com:/i, "https://github.com/")
    .replace(/^ssh:\/\/git@github\.com\//i, "https://github.com/")
    .replace(/^(?:https?|git):\/\/(?:[^/@]+@)?(?:www\.)?github\.com\//i, "https://github.com/")
    .replace(/\.git$/i, "")
    .replace(/\/$/, "")
    .toLowerCase();
}

/**
 * Return a rejection reason when an Arvelo task is not allowed to execute.
 * An unrelated Git remote is outside this project-specific gate.
 */
export function arveloGateRejection(input: {
  origin: string;
  accepted: boolean;
  required?: boolean;
  acceptedWorkspaceRoot?: string;
  actualWorkspaceRoot: string;
  platform?: string;
}): string | undefined {
  const origin = normalizeGitRemote(input.origin);
  if (origin === ARVELO_PRODUCTION_REMOTE) {
    return "M0/A0 execution gate blocked: production repository melusin90-pixel/Arvelo is prohibited. Use ketoecrafts/Arvelo-testing.";
  }
  if (input.required && origin !== ARVELO_TESTING_REMOTE) {
    return "M0/A0 execution gate blocked: the origin changed after M0 evidence was recorded. Re-run M0 and obtain A0 acceptance.";
  }
  if (origin !== ARVELO_TESTING_REMOTE) return undefined;
  if (!input.accepted || !input.acceptedWorkspaceRoot) {
    return "M0/A0 execution gate blocked: Arvelo workspace has not completed M0 verification and explicit A0 acceptance in VS Code.";
  }
  const normalizePath = (value: string) => {
    const resolved = value.replace(/[\\/]+$/, "");
    return input.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  if (normalizePath(input.actualWorkspaceRoot) !== normalizePath(input.acceptedWorkspaceRoot)) {
    return "M0/A0 execution gate blocked: accepted workspace root no longer matches the active Arvelo repository.";
  }
  return undefined;
}
