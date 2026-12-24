# Mqaphi Windows setup and operating runbook

## Prerequisites
- Windows 10/11 and VS Code.
- Git installed for local branch/commit/push operations.
- Node.js and npm installed for running the target project's tests.
- Access to the private Mqaphi mailbox repository through a fine-grained GitHub token.

## Install the VS Code extension
1. Download the final validated Mqaphi Windows VSIX after the consolidated qualification cycle.
2. In VS Code, open Extensions.
3. Select the ... menu and choose Install from VSIX.
4. Select the Mqaphi VSIX.
5. Restart/reload VS Code if prompted.

The mailbox agent is bundled inside the VSIX. You do not need to clone the Mqaphi source repository or copy code into VS Code.

## Create a narrowly scoped GitHub token
In GitHub, create a fine-grained personal access token:
- Resource owner: the owner of the mailbox repository.
- Repository access: Only select repositories → chatgpt-vscode-bridge.
- Repository permissions: Issues = Read and write; Metadata = Read-only.
- Do not grant Contents, Actions, Administration, or access to unrelated repositories.

This token is only for the task mailbox. Local file access and Git operations use the Windows workspace and its existing Git credential manager.

## Start Mqaphi
1. Open the intended project folder in VS Code. Arvelo Account B testing is the planned deployment workspace.
2. Run **Mqaphi: Connect GitHub Mailbox** once.
3. Enter the fine-grained token in the password prompt. It is stored in VS Code SecretStorage, never in ChatGPT or a project file.
4. Mqaphi starts automatically after connection.
5. On later VS Code activations, Mqaphi automatically starts mailbox polling when the stored token and an open workspace are available. No manual start command is required after a normal restart.

## How ChatGPT sends work
ChatGPT acts as Lead Engineer and creates an immutable assignment in the private GitHub mailbox. The assignment defines the objective, guidelines, ordered steps, allowed paths/operations and dependencies. Mqaphi checks the issue author against the configured mailbox actor, validates the complete plan and executes only the supplied steps inside the currently opened workspace. Results and checkpoints are posted as issue comments for ChatGPT to review.

The default poll interval is 60 seconds. Tasks wait safely while the computer is offline.

## Task-scoped autonomy and approval boundaries
The immutable assignment envelope authored by the authorized user is the authorization for routine, bounded engineering work listed in that assignment. Mqaphi does not need a separate prompt for each file or command.

Pre-authorized within an assignment:
- Creating new files and replacing specified files with expected-SHA-256 checks.
- Running named project validation, test and build scripts, plus the fixed npm dependency-install operation when explicitly assigned.
- Creating local feature branches and committing only the selected paths.
- Pushing to the exact locally configured origin from a non-protected branch after revalidating the origin, branch and exact commit SHA. Force-push is never used.

Interactive approval remains required for:
- Restoring a file from backup.
- Destructive/data-loss actions.
- Protected-branch integration, release publication and production deployment.
- Credential/permission changes or any action that expands the authorized workspace or assignment scope.

Standalone file writes and validation tasks outside an assignment continue to use local approval. File replacement retains expected-hash checks, local backups and metadata-only audit records. Pushes are disabled until an exact origin URL is configured in `theBridge.allowedGitRemote`. For Arvelo, verify that origin is the Account B testing repository before setting this value. Main/master/production pushes are blocked.

## Verification
1. Open the Mqaphi output channel and confirm automatic startup is reported.
2. Ask ChatGPT to create a read-only `workspace.status` assignment.
3. Wait for the agent to poll (up to the configured interval).
4. Confirm the issue receives a result comment and bridge-complete label.
5. Test a bounded `workspace.read` assignment.
6. Test an assignment-scoped `workspace.create` and confirm it completes without a per-step approval prompt.
7. Test a standalone `workspace.write` or backup restore and confirm the appropriate approval prompt remains.
8. Confirm backups and audit records are created where applicable.

## Recovery
- Use **Mqaphi: Stop Mailbox Agent** only when intentionally stopping polling.
- Check the Mqaphi output channel for startup, polling and error evidence.
- Mqaphi automatically restarts on the next VS Code activation when the token and workspace are available.
- If an assignment was interrupted while running, it is held for explicit Lead Engineer resolution; uncertain work is not replayed automatically.
- A resume retries the failed/in-flight step from the durable next-step index. It does not replay already checkpointed steps. Inspect possible partial side effects before resolving.
- Revoke the fine-grained token in GitHub if it is suspected compromised.
