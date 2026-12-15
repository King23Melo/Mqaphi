# Mqaphi 0.11.1 — Lifecycle Reliability Acceptance

## Release scope

This release carries forward the 0.11.0 workspace identity/recovery, durable assignment lifecycle, checkpoint, evidence, diagnostics, dashboard and isolated-workspace qualification foundations. It consolidates the lifecycle reliability corrections for MQ-T01, MQ-T02, MQ-T03 and the outstanding MQ-T05/MQ-T06 work.

## Changes in 0.11.1

| Area | Change | Evidence |
|---|---|---|
| Expected rejection outcomes | Envelope parsing/validation failures are reported as `expected-rejection`, distinct from execution failures, and use `bridge-rejected`. | Integration test verifies result outcome, execution state, label and no execution-start marker. |
| Durable state and labels | Revisioned durable assignment comments remain authoritative. Lifecycle labels are reconciled on mailbox polls; transient label-write failures are retried. | Integration tests cover stale queued labels and retry after a simulated transient GitHub label-write failure. |
| Mailbox-wide diagnostics | `workspace.diagnostics` includes mailbox issue count, assignment count, state counts, slot occupancy, available slots and assignment checkpoint/dependency summaries. | Integration tests verify diagnostics payload and pagination beyond the first 100 mailbox issues. |
| Mailbox pagination | Polling reads all pages up to a 10,000-issue ceiling and fails closed rather than publishing incomplete counts. | Pagination integration test verifies page two and the full mailbox count. |
| Restart recovery | Existing durable restart recovery and checkpoint tests are retained. Interrupted running assignments remain held failures and uncertain active steps are not replayed automatically. | Existing lifecycle unit and actual-agent restart integration tests in the full validation suite. |

## Validation evidence

Validated release head: `1ff4886a1ab18d76b00ce337ae8f060f621fcd18`.

- Ubuntu: 142/142 tests passed (CI run 457).
- Windows: 142/142 tests passed (CI run 457).
- VSIX build and artifact upload: passed (Build VSIX run 408).
- Artifact: `mqaphi-vscode-0.11.1` (artifact ID `16864050196`).
- Artifact SHA-256: `743049783c86e1ce84ff6c988f52f9ac7f0b83f71dd7895a4b3ece8e2381248e`.

These checks validate the exact release head. Local operational acceptance and the six isolated-workspace qualification gates remain outstanding.

## Operational qualification still required

- Local Windows acceptance in the user's actual VS Code environment.
- Confirm the installed extension and loaded mailbox-agent build identity match 0.11.1.
- Exercise restart at mutation boundaries and verify no duplicate side effects.
- Exercise approval allow, deny, timeout and shutdown with pending approval.
- Verify recovery backup integrity, restore/rollback and workspace identity enforcement.
- Complete all six isolated-workspace qualification gates independently before enabling isolated execution.

## Safety and release controls

- Source changes are confined to the Mqaphi source repository and the dedicated lifecycle reliability branch.
- No changes are made to the Bridge-Test-Workspace.
- No merge to `main` is authorised by this work.
- Isolated-workspace execution remains disabled.
- Arvelo dispatch remains blocked pending the M0/A0 workspace verification gate and local Mqaphi acceptance.
- This document does not declare local operational acceptance or isolated-workspace qualification complete.
