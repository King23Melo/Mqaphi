# Mqaphi 0.11.2 — Lifecycle and Checkpoint Recovery Acceptance

## Release scope

This release carries forward the 0.11.0 workspace identity/recovery, durable assignment lifecycle, evidence, diagnostics, dashboard and isolated-workspace qualification foundations, together with the 0.11.1 lifecycle reliability corrections and Phase 1 deterministic checkpoint recovery.

## Changes in 0.11.2

| Area | Change | Evidence |
|---|---|---|
| Expected rejection outcomes | Invalid task envelopes are reported as `expected-rejection`, distinct from execution failures. | Existing integration coverage verifies result, label and no execution start. |
| Durable state and labels | Revisioned assignment comments remain authoritative; lifecycle labels reconcile from durable state. | Existing integration tests cover stale labels and transient label API failures. |
| Mailbox diagnostics | Includes mailbox issue count, assignment count, lifecycle counts, slot occupancy and checkpoint/dependency summaries. | Existing pagination and diagnostics integration tests. |
| Deterministic checkpoint pause | `testPauseAfterCheckpoint` is accepted only in `BRIDGE_TEST_MODE=1`, and only before a remaining step. | Protocol test verifies production-mode rejection and checkpoint bounds. |
| Durable pause lifecycle | Mqaphi persists `paused-at-checkpoint` after a completed checkpoint, holds the slot and does not schedule the next step after restart. | Lifecycle tests and actual child-process restart/resume integration test. |
| Explicit recovery | A paused assignment requires `/mqaphi resolve <assignmentId> resume` or `cancel`; workspace identity is revalidated after restart. | Integration test checks no automatic continuation and explicit resume. |

## Validation

The consolidated Phase 1 head is undergoing the Ubuntu and Windows CI matrix and VSIX build. Record exact run numbers, test totals, artifact ID and SHA-256 here after those runs complete. No local acceptance is implied by CI.

## Operational qualification still required

- Install this exact 0.11.2 VSIX in the user's VS Code environment.
- Confirm extension and bundled mailbox-agent version identity.
- Perform the controlled checkpoint pause, close/reopen VS Code, inspect the persisted pause, then explicitly resume.
- Verify the fixture mutation is not replayed and the next step completes exactly once.
- Separately exercise real interruption at mutation boundaries, approval allow/deny/timeout, shutdown with pending approval, recovery integrity and Windows filesystem fault injection.
- Complete all six isolated-workspace qualification gates before enabling isolated execution.

## Safety

- Source-only changes; no edits to `Bridge-Test-Workspace`.
- No merge to `main`.
- No Arvelo dispatch; hourly integration remains paused.
- Isolated-workspace execution remains disabled.
- This record does not declare local operational acceptance or the six isolation gates complete.
