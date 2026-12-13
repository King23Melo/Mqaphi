# The Bridge — verified programme status

Checkpoint: 13 December 2026.

## Architecture decision
The primary route is the GitHub task mailbox with a local VS Code agent. Custom ChatGPT MCP connections are not available on the current ChatGPT Go plan, so the direct Secure MCP Tunnel approach is not the deployment route for this account.

## Repository and PR state
- Private repository: King23Melo/chatgpt-vscode-bridge.
- Foundation PR #1 remains draft and unmerged.
- Mailbox implementation is on branch wp4/github-mailbox-agent.
- PR #6 is temporarily closed while implementation and CI triggers are stabilised; its branch is retained.
- Earlier direct-MCP/tunnel PRs #2–#5 were closed as superseded.
- No code has been merged to main.

## Implemented
- Local mailbox agent polls GitHub Issues every 60 seconds using ETag support.
- Structured task envelope with versioning, bounded task IDs, operation allowlist and configured author validation.
- GitHub issue author was verified as King23Melo using a temporary identity handshake issue (#7), which was then closed.
- Workspace listing, bounded reads with SHA-256, search, Git status and safe diffs.
- Local validation (typecheck/test/validate), with VS Code modal approval because project scripts execute code.
- Guarded file replacement with exact SHA-256, protected-path denial, backup and metadata-only audit.
- Local Git branch creation, commit and push behind VS Code approval; push disabled until exact origin URL is configured.
- Fine-grained token stored in VS Code SecretStorage; required scope is Issues read/write and Metadata read-only on the Bridge mailbox repository only.
- Agent bundled inside the VSIX; user does not need a separate Bridge source checkout or manual code copy/paste.
- Windows setup and mailbox protocol documentation.

## CI and artifact evidence
- Workflow run 49094764141 passed on both Ubuntu and Windows:
  - npm install
  - npm run validate
  - VS Code extension build
  - VSIX package
  - Windows artifact upload
- Windows artifact ID: 16667569014.
- Artifact name: the-bridge-vscode-windows.
- SHA-256: 21efb97a8cad2641c2261f2aafc89ebf1cfd2a525a986b213f6e8e2a58325acc.
- Packaged VSIX: the-bridge-vscode-0.6.0.vsix.
- VSIX contents were inspected; the compiled extension and bundled mailbox agent files are present.

## Cost controls
- Routine workspace tests are executed locally and do not consume GitHub Actions minutes.
- The extension workflow is now manual-dispatch only; automatic push/PR triggers were removed to prevent repeated Actions usage.
- GitHub REST API limits still apply. Polling is deliberately limited to one request per minute with ETag support.
- No paid hosting, public inbound listener or ChatGPT custom MCP subscription is required.

## Remaining gates
1. User installs the VSIX in Windows VS Code.
2. User creates a fine-grained GitHub token restricted to this Bridge repository, with Issues read/write and Metadata read-only, and enters it in the VS Code password prompt.
3. User opens the Arvelo Account B testing workspace and starts the mailbox agent.
4. ChatGPT sends a harmless workspace.status task; the local agent must post a result and bridge-complete label.
5. Verify read, search, validation approval, file-write approval/backup/audit, branch/commit approval and push-origin restrictions.
6. Only after the local handshake passes should the agent be used for Arvelo engineering work.
7. Merge the foundation and mailbox PRs only after explicit user approval.

## Safety boundaries
- The agent accepts only issues authored by the configured actor.
- No arbitrary shell, file deletion, force push, merge, secret-file access or production deployment tools.
- The active VS Code workspace is the only local root.
- The Arvelo Account B repository must be the configured origin before pushes are enabled.
- The Bridge must never access Arvelo production data or credentials.
