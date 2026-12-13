# The Bridge — verified programme status

Checkpoint: 13 December 2026. Status is based on the live private GitHub repository and observed workflow runs.

## Repository
- Repository: King23Melo/chatgpt-vscode-bridge (private).
- Default branch: main.
- Foundation branch: foundation/monorepo-ci.
- Foundation PR #1 remains draft and unmerged.
- Parallel work is isolated by branch and stacked pull requests; no work has been merged to main.

## Work packages

| Work package | Scope | Current evidence | Status |
|---|---|---|---|
| Foundation | TypeScript monorepo and Windows/Linux CI | PR #1; CI runs 49088175237 and 49088217657 passed on both OS runners | Implemented; review/merge pending |
| WP2 | MCP server, scoped read tools, Git status, fixed validation allowlist, path tests | PR #2; latest Ubuntu run 49093306748 passed; Windows job was still running at checkpoint | In progress |
| WP3 | VS Code commands to configure installation path and start/stop server; session write toggle | PR #3; run 49093272455 passed on Windows and Ubuntu | Implemented; extension-host acceptance pending |
| WP5 | Guarded file replacement with expected SHA-256, protected-path checks, backup and audit record | PR #5; CI run 49093323987 queued/in progress at checkpoint | In progress |
| WP6 | Threat model, Windows setup/runbook, CI workflow correction | PR #4; run 49093086151 passed on Ubuntu and Windows | Implemented; security review pending |
| Secure tunnel | Official tunnel-client configuration and ChatGPT connector | No account-specific tunnel or ChatGPT ping performed | Not started |
| Installation/acceptance | VSIX packaging, installation, end-to-end ChatGPT call | No local installation or live connector call | Not started |

## CI failure and correction
The first MCP server CI runs failed because the direct Zod dependency was pinned to 4.1.12 while MCP SDK v2.5.0 requires Zod ^4.2.0. The server dependency was corrected to Zod 4.6.7. The subsequent Ubuntu validation run passed; Windows validation was still in progress at the checkpoint. Earlier failed runs remain in history and are not counted as successful validation.

## Outstanding gates
1. Confirm Windows validation for the latest WP2 head and all WP5 tests.
2. Reconcile package dependencies, audit findings and produce a reproducible lockfile.
3. Review and integrate the stacked PRs in dependency order; no merge is implied by CI success.
4. Run MCP Inspector protocol tests and VS Code extension-host tests.
5. Install the official tunnel-client locally, configure a tunnel using locally entered credentials, and verify tunnel-client doctor.
6. Confirm the intended ChatGPT workspace can add a custom MCP server using the tunnel and make a harmless bridge_ping call.
7. Test read-only and write-enabled modes, approval prompts, path traversal, symlink escapes, backups, audit records, restart and connection-loss recovery.

## Constraints
- Do not put API keys, tunnel IDs tied to secrets, .env files, personal paths or machine state in Git.
- Do not use arbitrary shell execution or expose a public inbound listener.
- Do not merge PRs, publish a VSIX, or install system-wide without user approval.
- Do not mark the Bridge operational until a tool call succeeds from the intended ChatGPT conversation.
- Never modify Arvelo as part of Bridge development.
