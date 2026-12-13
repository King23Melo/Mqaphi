# The Bridge — verified programme status

Checkpoint: 13 December 2026. Based on live repository and workflow evidence.

## Repository
- King23Melo/chatgpt-vscode-bridge, private; default branch main.
- Foundation PR #1 remains draft and unmerged.
- No PR has been merged to main.
- Work is split across isolated branches; WP5 is stacked on WP2.

## Work packages

| WP | Scope | Verified evidence | Status |
|---|---|---|---|
| Foundation / PR #1 | TypeScript monorepo and CI | Runs 49088175237 and 49088217657 passed Windows and Ubuntu | Draft; merge pending |
| WP2 / PR #2 | MCP server, bounded workspace reads, Git status, fixed validation commands, path policy | Run 49093426903 passed npm install and npm run validate on Windows and Ubuntu; 3 policy tests passed | CI passed; review/protocol tests pending |
| WP3 / PR #3 | VS Code extension and Secure MCP Tunnel lifecycle | Run 49093272455 passed typecheck on Windows and Ubuntu; latest head adds SecretStorage tunnel setup and separate extension build workflow | Latest build validation pending |
| WP5 / PR #5 | Guarded file replacement, SHA-256 precondition, protected paths, backup and audit | Earlier stacked run 49093442325 passed; latest head 7b2efedf2b164b2dc86d64d5ea060c44a6ec81ff is under validation | In progress |
| WP6 / PR #4 | Threat model, Windows runbook, CI workflow and project status docs | Runs 49093392340 and 49093396388 passed | CI passed; security review pending |
| Stage 4 | Secure tunnel and actual ChatGPT connector | No account-specific tunnel or ChatGPT ping yet | Not complete |
| Stage 7 | Installation and end-to-end acceptance | No local installation or ChatGPT tool call yet | Not started |

## Defects found and corrected
1. MCP SDK v2.5.0 expects Zod 4.2 or later. Direct Zod dependency was raised from 4.1.12 to 4.6.7.
2. Windows canonical paths use a long path form while test setup may use an 8.3 alias. The test now compares against realpath's canonical result.

Failed CI runs are retained as history and are not counted as successful validation.

## Remaining acceptance gates
1. Complete latest Windows/Linux CI for WP3 and WP5.
2. Generate and commit a reproducible package lockfile; investigate the npm audit warning reported during install.
3. Run MCP Inspector protocol tests and VS Code extension-host tests.
4. Review and integrate the PR stack in dependency order. No merge is implied by passing CI.
5. Verify account/workspace eligibility, tunnel provisioning permissions and any applicable billing before entering a runtime key.
6. Start tunnel-client locally, confirm readiness, add the custom MCP server in ChatGPT, and prove a harmless bridge_ping from the intended conversation.
7. Test read-only and write-enabled flows, per-call approval, path traversal, symlink escape, backup restore, audit, process restart and tunnel disconnect.

## Non-negotiable controls
- No secrets, machine-specific paths or production data in Git.
- No public inbound MCP listener.
- No arbitrary shell execution, file deletion, or Git mutation tools.
- No merge, release, installation or system-wide changes without user approval.
- Never modify Arvelo as part of The Bridge.
