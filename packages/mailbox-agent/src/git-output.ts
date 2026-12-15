/**
 * Parse Git's --name-only result without confusing stderr diagnostics for paths.
 * Path strings are preserved verbatim; whitespace can be part of a valid filename.
 */
export function parseGitNameOnlyResult(result: { stdout: string; stderr: string }): {
  files: string[];
  diagnostics?: string;
} {
  return {
    // Git's -z mode makes every pathname unambiguous, including names containing newlines.
    files: result.stdout.split("\0").filter(name => name.length > 0),
    ...(result.stderr ? { diagnostics: result.stderr } : {})
  };
}

/** Push only the commit explicitly shown in the local approval prompt to the named branch. */
export function gitPushRefspec(branch: string, commitSha: string): string {
  if (!branch || ["main", "master", "production"].includes(branch.toLowerCase()) ||
      branch.startsWith("-") || branch.includes("..") || branch.includes("@{") ||
      branch.endsWith("/") || branch.endsWith(".") || branch.includes("//") ||
      /[\\\\ ~^:?*\\[\]]/.test(branch)) {
    throw new Error("Invalid Git push branch.");
  }
  if (!/^[a-f0-9]{40,64}$/i.test(commitSha)) throw new Error("Invalid Git push commit SHA.");
  return `${commitSha}:refs/heads/${branch}`;
}

/** Build a staging command that treats every approved filename as a literal path, not Git pathspec syntax. */
export function gitAddArguments(paths: readonly string[]): string[] {
  return ["--literal-pathspecs", "add", "--", ...paths];
}

/** Permit only network Git remotes that do not embed HTTPS credentials or query tokens. */
export function validateGitPushRemote(remote: string): void {
  if (!remote || remote.startsWith("-") || remote.includes(String.fromCharCode(10)) || remote.includes(String.fromCharCode(13)) || /\s/.test(remote)) {
    throw new Error("Invalid Git push remote.");
  }
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:.+$/.test(remote)) return; // SCP-style SSH remote.
  let parsed: URL;
  try { parsed = new URL(remote); }
  catch { throw new Error("Git push remote must be an HTTPS/SSH URL or SCP-style SSH remote."); }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "ssh:") ||
      !parsed.hostname || parsed.password || parsed.search || parsed.hash ||
      (parsed.protocol === "https:" && parsed.username)) {
    throw new Error("Git push remote must use HTTPS/SSH without embedded credentials, query tokens or fragments.");
  }
}

/** Build a diff command that treats the selected filename as a literal path. */
export function gitDiffArguments(path: string): string[] {
  return ["--literal-pathspecs", "diff", "--no-ext-diff", "--", path];
}


export type GitFailureClassification = "not-a-repository" | "unavailable";

/**
 * Classify a failed Git inspection without hiding genuine repository failures.
 * Git for Windows may omit stderr from execFile's error message for exit 128;
 * in that case the caller supplies whether Git metadata exists in this path's
 * ancestor chain. Existing metadata and explicit Git directory overrides take precedence, so broken repositories remain unavailable.
 */
export function classifyGitFailure(input: {
  message: string;
  exitCode?: string | number;
  hasGitMetadata?: boolean;
  gitEnvironmentOverride?: boolean;
}): GitFailureClassification {
  // Existing metadata or explicit Git directory overrides mean that a
  // repository may exist but be damaged, inaccessible or misconfigured.
  if (input.hasGitMetadata === true || input.gitEnvironmentOverride === true) return "unavailable";
  if (/not a git repository|outside a work tree|outside a working tree|must be run in a work tree/i.test(input.message)) {
    return "not-a-repository";
  }
  const hasExplicitFailureDiagnostic = /\\b(?:fatal|error):/i.test(input.message);
  if (String(input.exitCode ?? "") === "128" &&
      input.hasGitMetadata === false &&
      input.gitEnvironmentOverride !== true &&
      !hasExplicitFailureDiagnostic) {
    return "not-a-repository";
  }
  return "unavailable";
}
