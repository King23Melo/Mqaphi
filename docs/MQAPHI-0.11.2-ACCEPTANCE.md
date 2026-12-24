# Mqaphi 0.11.2 — Lifecycle and Checkpoint Recovery Acceptance

## Release identity

- Version: `0.11.2`
- Release branch: `release/mqaphi-0.11.2-phase1`
- Pull request: [#133 — Mqaphi 0.11.2 — lifecycle reliability and deterministic restart recovery](https://github.com/King23Melo/chatgpt-vscode-bridge/pull/133)
- Validated source commit: `1d4170a93f17266bec012f0aa3d9860e073ae27f`
- Current PR head after this documentation-only acceptance update: `d569e442538aa1ebfbd10849731a9afd8849d676`
- PR status: open draft; not merged.
- VSIX build: [Build run #418](https://github.com/King23Melo/chatgpt-vscode-bridge/actions/runs/49516064339)
- Artifact: `mqaphi-vscode-0.11.2` (artifact ID `16867290946`)
- Artifact SHA-256: `26ce76ed45ac11b08b98bc3f6121a895fc6c1e09979ee8e8d83633809520c9ea`

The acceptance-record commit changes documentation only. The validated source and VSIX package were both produced from source commit `1d4170a93f17266bec012f0aa3d9860e073ae27f`; no runtime source changed in the subsequent documentation commit.

## Release scope

This release carries forward the 0.11.0 workspace identity/recovery, durable assignment lifecycle, evidence, diagnostics, dashboard and isolated-workspace qualification foundations, together with the 0.11.1 lifecycle reliability corrections and Phase 1 deterministic checkpoint recovery.

## Changes in 0.11.2

| Area | Change | Evidence |
|---|---|---|
| Expected rejection outcomes | Invalid task envelopes are reported as `expected-rejection`, distinct from execution failures. | Integration coverage verifies result, label and no execution start. |
| Durable state and labels | Revisioned assignment comments remain authoritative; lifecycle labels reconcile from durable state. | Integration tests cover stale labels and transient label API failures. |
| Mailbox diagnostics | Includes mailbox issue count, assignment count, lifecycle counts, slot occupancy and checkpoint/dependency summaries. | Pagination and diagnostics integration tests. |
| Deterministic checkpoint pause | `testPauseAfterCheckpoint` is accepted only in `BRIDGE_TEST_MODE=1`, and only before a remaining step. | Protocol test verifies production-mode rejection and checkpoint bounds. |
| Durable pause lifecycle | Mqaphi persists `paused-at-checkpoint` after a completed checkpoint, holds the slot and does not schedule the next step after restart. | Lifecycle tests and actual child-process restart/resume integration test. |
| Explicit recovery | A paused assignment requires `/mqaphi resolve <assignmentId> resume` or `cancel`; workspace identity is revalidated after restart. | Integration test checks no automatic continuation and explicit resume. |

## CI validation

Workflow run [#467](https://github.com/King23Melo/chatgpt-vscode-bridge/actions/runs/49516051035) completed successfully on 15 December 2026 for the validated source commit. Both matrix jobs completed `npm install` and `npm run validate`.

| Platform | Job ID | Result | Tests | Passed | Failed | Skipped |
|---|---:|---|---:|---:|---:|---:|
| Ubuntu | 152442870632 | Success | 145 | 145 | 0 | 0 |
| Windows | 152442870966 | Success | 145 | 145 | 0 | 0 |

The validation script ran workspace TypeScript checks and the Node test suite. Both platforms reported zero failed and zero skipped tests. The deterministic checkpoint pause/restart test passed on both platforms, as did workspace identity and malformed-envelope rejection coverage.

### Log observations and outstanding warnings

No failing test or failed workflow step was found in either job log. The logs do contain non-blocking maintenance/security warnings:

- `npm install` reported **2 moderate-severity dependency vulnerabilities** on each platform. They were not remediated as part of this acceptance update; review with `npm audit` before treating dependency security as clean.
- npm reported the deprecated `@secretlint/secretlint-rule-preset-recommend@10.2.2` package.
- Node emitted a `punycode` deprecation warning.
- GitHub Actions warned that `actions/checkout@v4` and `actions/setup-node@v4` target the deprecated Node.js 20 runtime and were being forced onto Node.js 24.

These warnings did not fail validation, but should be tracked separately. They are not evidence of a test failure.

## Operational qualification still required

CI validation is complete; local installed-runtime acceptance is not. The following remain required:

- Install this exact 0.11.2 VSIX in the user's VS Code environment.
- Confirm extension and bundled mailbox-agent version identity.
- Perform the controlled checkpoint pause, close/reopen VS Code, inspect the persisted pause, then explicitly resume.
- Verify the fixture mutation is not replayed and the next step completes exactly once.
- Separately exercise real interruption at mutation boundaries, approval allow/deny/timeout, shutdown with pending approval, recovery integrity and Windows filesystem fault injection.
- Complete all six isolated-workspace qualification gates before enabling isolated execution.

## Safety and release status

- Source-only changes; no edits to `Bridge-Test-Workspace`.
- No merge to `main`.
- No Arvelo dispatch; hourly integration remains paused.
- Isolated-workspace execution remains disabled.
- PR #133 remains open and unmerged.
- This record confirms CI validation and artifact production only. It does not declare local operational acceptance or the six isolation gates complete.
