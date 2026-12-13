# The Bridge

The Bridge is a private GitHub task mailbox and local Windows agent that lets ChatGPT work with a selected VS Code workspace without requiring the user to copy code between ChatGPT and the editor.

## Architecture
1. ChatGPT creates a structured task issue in this private repository using its existing authorised GitHub connection.
2. The local VS Code extension starts the bundled mailbox agent on the user's computer.
3. The agent polls GitHub Issues at a controlled interval and accepts only task issues from the configured GitHub actor.
4. It runs a fixed set of workspace operations inside the selected local folder.
5. Results and test logs are posted as issue comments for ChatGPT to read.
6. Project scripts, file writes, Git commits, branch creation and pushes require a local VS Code approval prompt.

## Operations
- workspace.status, workspace.list, workspace.read, workspace.search
- workspace.validate (typecheck, test, validate, lint only when defined in the selected workspace package.json; local approval required)
- assignment.execute (up to three supervised parent assignments concurrently; each contains 1–20 explicit sequential steps, with no autonomous step generation or nested assignments)
- workspace.write (existing files only, exact SHA-256 required, backup and audit)
- git.diff, git.create_branch, git.commit, git.push (local approval required; push disabled until exact origin URL is configured)

No arbitrary shell, file deletion, force push, merge, secret-file access or production deployment tools are exposed. Concurrent assignments share one workspace: read-only operations may overlap, while validation, writes and Git mutations use a global exclusive lock. Human approvals are correlated per task; assignments do not receive isolated worktrees or independent Git branches.

## Install for normal use
1. Download the Windows VSIX artifact from the latest successful Bridge extension build.
2. In VS Code, open Extensions → ... → Install from VSIX.
3. Open the project workspace ChatGPT should work in.
4. Run The Bridge: Connect GitHub Mailbox.
5. Create a fine-grained GitHub token restricted to this repository only, with Issues read/write and Metadata read-only. Enter it in the local password prompt; it is stored in VS Code SecretStorage.
6. Run The Bridge: Start Mailbox Agent.

The mailbox agent is bundled inside the VSIX. A separate Bridge source checkout, Node installation or copy/paste of source code is not required to install the extension. Git and Node/npm are still needed for local Git and project test commands.

See docs/WINDOWS_SETUP.md, docs/MAILBOX_PROTOCOL.md, and docs/THREAT_MODEL.md.

## Developer build
Requirements: Node.js 22+, npm 10+.

From the repository root run:
- npm install
- npm run validate
- npm run build --workspace=the-bridge-vscode
- npm run package --workspace=the-bridge-vscode

The build compiles the mailbox agent and bundles it inside the VSIX.

## Limits and cost
- Routine tests run on the local computer and do not consume GitHub Actions minutes.
- The mailbox still uses GitHub REST API requests and is subject to GitHub API rate limits.
- Polling defaults to once per minute; the agent uses ETags and does not poll continuously.
- If the computer or agent is offline, tasks wait in GitHub until it reconnects.
- No paid hosting or public inbound network listener is required.

## Project boundary
The Bridge is independent from Arvelo. It must never share production credentials or data. For Arvelo, select the Account B private testing workspace and configure the exact Account B origin before enabling pushes.
