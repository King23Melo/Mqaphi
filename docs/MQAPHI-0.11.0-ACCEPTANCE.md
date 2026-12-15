# Mqaphi 0.11.0 — Consolidated engineering acceptance

## Release scope

This release carries forward the 0.10.0 workspace identity/recovery, durable assignment lifecycle, checkpoint, evidence, diagnostics and dashboard foundations. It adds a first-class dependency graph to the engineering dashboard and exposes the isolated-workspace qualification gate in both the mailbox protocol and dashboard.

## Capability status

| Capability | Implementation status | Evidence required before operational acceptance |
|---|---|---|
| Workspace identity and recovery | Implemented in the 0.10.0 foundation; retained | Local wrong-root rejection, restart revalidation, backup integrity, approved restore and rollback |
| Assignment lifecycle and checkpoints | Implemented in the 0.10.0 foundation; retained | Local restart at mutation boundaries, no replay of uncertain side effects, reject/resume/cancel and slot accounting |
| Evidence and diagnostics | Implemented in the 0.10.0 foundation; retained | Local before/after Git evidence, immutable plan fingerprint, read-only diagnostics |
| Dashboard and dependency visualisation | Dependency graph and isolation gate added | Verify graph states, missing prerequisites, accepted prerequisites, slot/approval state and stale snapshot behaviour |
| Isolated workspaces | Qualification gate implemented; execution intentionally disabled | All gates below must be independently verified before a later release can enable worktree execution |

## Isolated-workspace qualification gates

1. Workspace identity survives restart and rejects mismatches.
2. Recovery points are workspace-bound, integrity-checked and reversible.
3. Checkpoints resume without replaying uncertain side effects.
4. Approvals are bound to the exact assignment, workspace and operation.
5. Worktrees are contained in a managed root and cannot target the primary workspace.
6. Parallel assignments cannot race shared Git metadata or workspace mutations.

The mailbox exposes `workspace.isolation.status` as a read-only status operation. It cannot create, switch, route assignments into, or clean up worktrees. The capability remains disabled regardless of task-envelope content or environment variables. No GitHub assignment can self-certify local acceptance.

## Required qualification

- Run the complete repository validation suite on Ubuntu and Windows.
- Package one VSIX and verify its manifest version and archive integrity.
- Install once in the dedicated Mqaphi test workspace.
- Run the local acceptance suite as one session, including wrong-workspace rejection, restart recovery, checkpoint integrity, approval allow/deny/timeout, recovery restore/rollback, dashboard/dependency rendering and diagnostics.
- Record evidence per gate. Do not enable isolated workspaces until every gate passes on both supported operating systems.
- Do not resume Arvelo assignment dispatch until the M0/A0 workspace gate is independently accepted.

## Release boundaries

This branch is a candidate only. It must not merge into `main`, install into a user workspace, mutate Arvelo, or enable isolated workspaces without explicit authorization and completed acceptance evidence.
