/**
 * Fail-closed qualification gate for isolated workspaces.
 *
 * Worktree creation/execution is deliberately unavailable until a separate,
 * locally verified acceptance record exists. A GitHub task cannot self-assert
 * those results or turn this capability on.
 */
export type IsolationGate = {
  id: string;
  description: string;
  qualified: false;
  evidenceRequired: string;
};

const REQUIRED_GATES: readonly IsolationGate[] = [
  { id: "workspace-identity", description: "Canonical workspace identity survives restart and rejects mismatches.", qualified: false, evidenceRequired: "Local Windows and Ubuntu identity-mismatch/restart acceptance." },
  { id: "recovery-integrity", description: "Recovery points are workspace-bound, integrity-checked and safely reversible.", qualified: false, evidenceRequired: "Local restore and rollback acceptance with hash verification." },
  { id: "checkpoint-restart", description: "Assignment checkpoints resume without replaying uncertain side effects.", qualified: false, evidenceRequired: "Crash/restart acceptance at every mutation boundary." },
  { id: "approval-isolation", description: "Approvals are bound to the exact assignment, workspace and operation.", qualified: false, evidenceRequired: "Approval allow/deny/timeout and stale-approval acceptance." },
  { id: "worktree-containment", description: "Worktrees remain inside a dedicated managed root and cannot target the primary workspace.", qualified: false, evidenceRequired: "Path traversal, symlink, collision and cleanup acceptance." },
  { id: "parallel-mutation-safety", description: "Parallel assignments cannot race shared Git metadata or workspace mutations.", qualified: false, evidenceRequired: "Concurrent Windows/Linux stress and fault-injection acceptance." }
] as const;

export function getIsolationReadiness() {
  const gates = REQUIRED_GATES.map(gate => ({ ...gate }));
  const qualified = gates.every(gate => gate.qualified);
  return {
    schemaVersion: 1 as const,
    capability: "isolated-workspaces" as const,
    enabled: false as const,
    qualified,
    state: "qualification-required" as const,
    executionAvailable: false as const,
    gates,
    blockers: gates.filter(gate => !gate.qualified).map(gate => ({
      gate: gate.id,
      reason: gate.evidenceRequired
    })),
    policy: "No worktree creation, switching, assignment routing or cleanup is permitted through the mailbox until all local acceptance gates are independently verified and a release explicitly enables the capability."
  };
}

/** This guard is intentionally unconditional in this release. */
export function assertIsolationExecutionUnavailable(): never {
  throw new Error("Isolated workspace execution is disabled pending local safety qualification. No worktree was created or changed.");
}
