export type FailureCategory =
  | "workspace-identity"
  | "assignment-integrity"
  | "dependency"
  | "approval"
  | "validation"
  | "git"
  | "filesystem"
  | "network"
  | "interrupted"
  | "unknown";

export interface FailureDiagnosis {
  category: FailureCategory;
  retryable: boolean;
  severity: "warning" | "critical";
  summary: string;
  recommendedAction: string;
}

/** Deterministic, non-mutating failure classification for diagnostics and the dashboard. */
export function classifyAssignmentFailure(message: string | undefined): FailureDiagnosis | undefined {
  if (!message?.trim()) return undefined;
  const value = message.toLowerCase();
  if (/workspace identity|expectedworkspaceroot|canonical workspace|workspace root mismatch/.test(value)) {
    return { category: "workspace-identity", retryable: false, severity: "critical", summary: "Workspace identity could not be proven.", recommendedAction: "Stop execution. Reopen the intended workspace and re-run the read-only identity check; do not auto-switch folders." };
  }
  if (/plan (?:fingerprint|changed)|assignment identity|envelope revision|durable assignment|checkpoint integrity/.test(value)) {
    return { category: "assignment-integrity", retryable: false, severity: "critical", summary: "Assignment identity or durable progress failed integrity checks.", recommendedAction: "Keep the assignment held. Reconcile the GitHub envelope and durable checkpoint history before an explicit Lead Engineer resolution." };
  }
  if (/dependenc|prerequisite|dependency graph/.test(value)) {
    return { category: "dependency", retryable: false, severity: "warning", summary: "A prerequisite is missing, unaccepted or invalidated.", recommendedAction: "Review the dependency graph and wait for every prerequisite to reach Lead Engineer Accepted." };
  }
  if (/approval|denied|not approve|timed out/.test(value)) {
    return { category: "approval", retryable: false, severity: "warning", summary: "A required local approval was not granted.", recommendedAction: "Review the exact operation and workspace, then submit a new task if approval is appropriate." };
  }
  if (/npm run|validation|test failed|exit code/.test(value)) {
    return { category: "validation", retryable: true, severity: "warning", summary: "A project validation step did not pass.", recommendedAction: "Inspect the recorded command and output, fix the underlying defect, then explicitly resolve the assignment for a controlled retry." };
  }
  if (/\b(?:git|branch|commit|push|remote|refspec)\b/.test(value)) {
    return { category: "git", retryable: false, severity: "warning", summary: "A Git operation failed or was blocked by policy.", recommendedAction: "Inspect branch, repository identity and Git evidence; do not retry a push until the allowed remote and approval are verified." };
  }
  if (/file|path|directory|backup|restore|symlink|permission|eacces|enoent/.test(value)) {
    return { category: "filesystem", retryable: false, severity: "critical", summary: "A workspace file or recovery operation failed.", recommendedAction: "Preserve the current workspace. Inspect the target path and verified backup inventory before considering an approved recovery action." };
  }
  if (/github api|network|fetch failed|timeout|timed out|econn|enotfound|rate limit/.test(value)) {
    return { category: "network", retryable: true, severity: "warning", summary: "A remote service or network request failed.", recommendedAction: "Check connectivity and service limits; retry only after confirming the durable checkpoint was persisted." };
  }
  if (/interrupted|process restart|shutdown|unexpected exit/.test(value)) {
    return { category: "interrupted", retryable: false, severity: "critical", summary: "Execution stopped before its outcome could be proven.", recommendedAction: "Keep the assignment held and inspect the last durable checkpoint and before/after Git evidence before resuming." };
  }
  return { category: "unknown", retryable: false, severity: "warning", summary: "Failure cause is not classified.", recommendedAction: "Review the complete diagnostic and evidence record; do not automatically retry an unknown failure." };
}
