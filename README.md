# The Bridge

The Bridge is a private GitHub task mailbox and local Windows agent that lets ChatGPT work with a selected VS Code workspace without requiring the user to copy code between ChatGPT and the editor.

## Why the mailbox route
ChatGPT custom MCP server connections are restricted to supported Business and Enterprise/Edu workspaces. The GitHub mailbox route works through the already-authorized GitHub app connection and does not require a custom MCP subscription or public server endpoint.

## Architecture
1. ChatGPT creates a structured task issue in this private repository using its existing GitHub connection.
2. The local VS Code extension starts the mailbox agent on the user's computer.
3. The agent polls GitHub Issues at a controlled interval and accepts only task issues from the configured GitHub actor.
4. It runs a fixed set of workspace operations inside the selected local folder.
5. Results and test logs are posted as issue comments for ChatGPT to read.
6. File writes, Git commits, branch creation and pushes require a local VS Code approval prompt.

## Operations
- workspace.status, workspace.list, workspace.read, workspace.search
- workspace.validate (typecheck, test, validate only)
- workspace.write (existing files only, exact SHA-256 required, backup and audit)
- git.diff, git.create_branch, git.commit, git.push (local approval required; push disabled until exact origin URL is configured)

No arbitrary shell, file deletion, force push, merge, secret-file access or production deployment tools are exposed.

## Local setup
Requirements: Windows 10/11, VS Code, Git, Node.js 22+, npm 10+.

1. Clone this repository locally.
2. Run npm install, npm run validate, npm run build --workspace=the-bridge-vscode, and npm run package --workspace=the-bridge-vscode.
3. Install the generated VSIX from packages/vscode-extension.
4. Open the project workspace ChatGPT should work in.
5. Run The Bridge: Set Installation Path and select this Bridge repository.
6. Create a fine-grained GitHub token restricted to this repository only, with Issues read/write and Metadata read-only. No Contents or Actions permission is needed.
7. Run The Bridge: Connect GitHub Mailbox and enter the token in the local password prompt. It is stored in VS Code SecretStorage.
8. Run The Bridge: Start Mailbox Agent.

See docs/WINDOWS_SETUP.md and docs/MAILBOX_PROTOCOL.md.

## Limits and cost
- Routine tests run on the local computer and do not consume GitHub Actions minutes.
- The mailbox still uses GitHub REST API requests and is subject to GitHub API rate limits.
- Polling defaults to once per minute; the agent uses ETags and does not poll continuously.
- If the computer or agent is offline, tasks wait in GitHub until it reconnects.
- No paid hosting or public inbound network listener is required.

## Project boundary
The Bridge is independent from Arvelo. It must never share production credentials or data. For Arvelo, select the Account B private testing workspace and configure the exact Account B origin before enabling pushes.
