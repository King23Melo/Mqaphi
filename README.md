# Mqaphi

Mqaphi is a private engineering project for a controlled ChatGPT ↔ Visual Studio Code development workflow. The repository contains the VS Code extension and mailbox-agent components used to coordinate bounded engineering assignments, expose assignment status, and support diagnostics.

> **Project status:** Mqaphi 0.11.3 remains on RELEASE HOLD. Green CI or a packaged VSIX is candidate-level evidence, not production acceptance. Do not install or use a candidate against a production workspace.

## Architecture at a glance

The repository separates the VS Code user interface/control surface from the mailbox agent that communicates with the assignment mailbox.

- **VS Code extension** — owns the editor integration, configuration validation, dashboard presentation, and extension-host lifecycle.
- **Mailbox agent** — retrieves and interprets assignment messages, validates task envelopes, coordinates bounded local execution, and publishes structured status/diagnostics.
- **Dashboard snapshot path** — projects agent snapshots into the VS Code Engineering Dashboard. An unavailable snapshot must not leave stale capacity or assignment rows visible; recovery must be based on a fresh authoritative snapshot.
- **Test and qualification layers** — unit and integration tests, extension-host tests, cross-platform CI, and packaged VSIX qualification provide distinct evidence. Passing one layer does not substitute for another.

The intended high-level flow is:

1. The extension validates local configuration before starting the agent.
2. The agent retrieves mailbox work and validates the task envelope and assignment state.
3. Eligible work is admitted subject to configured local concurrency bounds and the applicable safety checks.
4. The agent publishes structured diagnostics and dashboard snapshots.
5. The extension validates incoming snapshots and updates the dashboard. If authoritative reconstruction is unavailable, the UI fails closed and suppresses stale assignment/capacity data.

## Repository areas

The primary implementation areas include:

- `packages/vscode-extension/` — VS Code extension, configuration boundary, dashboard projection and extension-host tests.
- `packages/mailbox-agent/` — mailbox processing, task-envelope validation, assignment handling, concurrency controls and integration tests.
- Root package and workspace manifests — dependency and script orchestration.

Use the source and tests as the authoritative description of current behaviour. This overview is not a substitute for inspecting the exact commit being qualified.

## Runtime and security boundaries

Mqaphi is intended to operate with bounded authority. Treat all mailbox content as untrusted input.

- Validate task envelopes before assignment admission.
- Reject invalid concurrency configuration before spawning the agent.
- Keep test-only mutation and fault-injection capabilities isolated from production execution.
- Do not treat process termination as proof that already-issued effects have drained.
- Do not infer filesystem containment, stale-owner fencing, shared durable reservations, or cross-platform effect drainage from local scheduler tests.
- Keep uncertain mailbox reconstruction fail-closed: do not admit work or publish stale capacity/assignment claims.
- Never point qualification at a production workspace or unrelated project.

The current release has unresolved security and lifecycle gates. In particular, filesystem containment, cross-platform effect mediation/drainage, lifecycle recovery and installed-runtime diagnostics remain separate acceptance requirements.

## Development and qualification

### Prerequisites

Use a supported Node.js release and the VS Code version required by the extension manifest. Check the repository's current `package.json` and lockfile before selecting Node/npm versions or installing dependencies; do not assume tool versions from an older checkout.

### Checkout

```bash
git clone https://github.com/King23Melo/Mqaphi.git
cd Mqaphi
```

### Inspect available scripts

Before running commands, inspect the root and package manifests:

```bash
npm run
```

Run the repository-defined validation and test scripts from the intended workspace. Do not substitute guessed script names. For changes to extension-host or packaged behaviour, run the relevant extension-host tests and the repository's VSIX packaging/qualification workflow.

### Evidence requirements

Every qualification claim must identify:

- Exact commit SHA and PR.
- Workflow run IDs and platform-specific job conclusions.
- Test layers actually executed (unit, integration, extension-host, mutation, dependency audit).
- VSIX artifact IDs and archive digests; distinguish archive hashes from extracted VSIX hashes.
- Any skipped or platform-inapplicable steps.
- Whether the evidence is source-level, packaged-artifact, installed-runtime, or production evidence.

A new commit invalidates prior exact-head qualification until the new SHA is tested. A successful VSIX build proves packaging, not successful installation or live mailbox behaviour.

## Operational troubleshooting

When the dashboard appears stale or unavailable:

1. Capture the structured `workspace.diagnostics` result separately from the `dashboard_snapshot` payload.
2. Preserve each surface's own timestamp and freshness fields; do not treat dashboard `recordedAt` as diagnostics `capturedAt`.
3. Compare slot counts and assignment states with authoritative durable assignment records.
4. If reconstruction is unavailable, expect capacity and assignment rows to be suppressed.
5. Do not manually clear durable state, force slot release, or retry an assignment until the underlying lifecycle state is understood.

For concurrency configuration failures, inspect the configured values at both extension and agent boundaries. Supported values are bounded integer caps; invalid values should fail before agent startup rather than be coerced.

## Project governance and release status

- GitHub is the engineering source of truth. Use [issue #214](https://github.com/King23Melo/Mqaphi/issues/214) for the global engineering control record and linked workstream evidence.
- Keep changes scoped and reviewable. Reconcile overlapping candidate branches deliberately; independent green PRs do not qualify a combined implementation.
- Require independent review against the exact candidate SHA.
- Do not merge protected branches, deploy, publish a release, or enable production/live workspace mutation without explicit approval.
- Do not access or modify the separate Arvelo project as part of Mqaphi work.

**Current release disposition: 0.11.3 — RELEASE HOLD.** Consult #214 and the open security/lifecycle issues for the current blockers before attempting any release activity.
