# Windows setup and operating runbook

## Prerequisites
- Windows 10/11, VS Code, Git, Node.js 22 or later, npm 10 or later.
- A local clone of this private Bridge repository.
- The project workspace to expose (for Arvelo, use the Account B private testing clone).

## Build the extension
From the Bridge repository root in PowerShell:

```powershell
npm install
npm run validate
npm run build --workspace=the-bridge-vscode
npm run package --workspace=the-bridge-vscode
```

Install the VSIX generated under packages/vscode-extension using VS Code: Extensions view > ... > Install from VSIX.

## Create a narrowly scoped GitHub token
In GitHub, create a fine-grained personal access token:
- Resource owner: the owner of the Bridge repository.
- Repository access: Only select repositories → chatgpt-vscode-bridge.
- Repository permissions: Issues = Read and write; Metadata = Read-only.
- Do not grant Contents, Actions, Administration, or access to the Arvelo repository.

The token is only for the task mailbox. Local file access and Git operations use the Windows workspace and its existing Git credential manager.

## Configure the local agent
1. Open the Arvelo Account B testing folder in VS Code.
2. Run **The Bridge: Set Installation Path** and select the local Bridge repository folder.
3. Run **The Bridge: Connect GitHub Mailbox**.
4. Enter the fine-grained token in the password prompt. It is stored in VS Code SecretStorage, never in ChatGPT or a project file.
5. Run **The Bridge: Start Mailbox Agent**.
6. Keep VS Code and the agent running while ChatGPT sends tasks.

## How ChatGPT sends work
ChatGPT creates an issue in the private Bridge repository with the bridge-task label and the documented JSON envelope. The local agent checks the issue author against the configured mailbox actor, validates the operation and executes only supported operations inside the currently opened workspace. Results are posted as issue comments.

The default poll interval is 60 seconds. Tasks wait safely while the computer is offline.

## Local approvals
A VS Code modal approval is required for:
- Replacing a workspace file.
- Creating a Git branch.
- Creating a Git commit.
- Pushing the current branch to origin.

File replacement requires the current SHA-256 and creates a local backup and metadata-only audit record. Pushes are disabled until an exact origin URL is configured in theBridge.allowedGitRemote. For Arvelo, verify that origin is the Account B testing repository before setting this value. Main/master/production pushes are blocked; force push is not exposed.

## Verification
1. Start the agent and confirm the output channel reports a successful startup.
2. Ask ChatGPT to create a workspace.status task.
3. Wait for the agent to poll (up to the configured interval).
4. Confirm the issue receives a result comment and bridge-complete label.
5. Test a workspace.read task on a harmless source file.
6. Test a workspace.write task on a disposable file and confirm the VS Code approval prompt appears.
7. Confirm the backup and audit record are created.
8. Only then use the agent for real project changes.

## Recovery
- Run **The Bridge: Stop Mailbox Agent**.
- Check the The Bridge output channel.
- Restart the agent. Issues with a completed result are not executed again.
- If a task was interrupted after its started marker, the agent marks it failed rather than replaying a possibly non-idempotent operation.
- Revoke the fine-grained token in GitHub if it is suspected compromised.
