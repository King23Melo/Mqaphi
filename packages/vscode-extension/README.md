# Mqaphi — VS Code engineering agent

Mqaphi is a private VS Code extension that runs bounded engineering assignments in the currently selected local workspace. ChatGPT acts as Lead Engineer: it defines the work package, ordered steps, allowed operations, dependencies and acceptance criteria. Mqaphi executes that immutable assignment and reports evidence through the configured private GitHub Issues mailbox.

This is a private user build, not a Marketplace publication.

## Commands

- **Mqaphi: Connect GitHub Mailbox** — validate mailbox access, store the token in VS Code SecretStorage and start the agent.
- **Mqaphi: Start Mailbox Agent** — start polling manually.
- **Mqaphi: Stop Mailbox Agent** — request graceful shutdown.
- **Mqaphi: Show Status** — open the Mqaphi output channel and report the current process/workspace state.

## First-time setup

1. Open the project folder Mqaphi should work in.
2. Run **Mqaphi: Connect GitHub Mailbox**.
3. Supply a fine-grained GitHub token restricted to the configured mailbox repository. Grant Issues read/write and Metadata read-only. The token is stored in VS Code SecretStorage; it is not written to workspace files.
4. Connecting starts the mailbox agent automatically.
5. On later VS Code activations, Mqaphi automatically starts polling when a workspace is open and the stored token is available. If VS Code starts without a workspace, opening a folder triggers the startup check.
6. Set `theBridge.allowedGitRemote` to the exact origin URL only when task-scoped feature-branch pushes are required. An empty value disables pushes. Pushes use the machine's existing local Git credentials; the mailbox token does not grant repository Contents or Actions access.

The mailbox token is only for reading and writing issues in the configured mailbox repository. Grant Issues read/write and Metadata read-only; no Contents or Actions permission is needed. Authenticate local Git separately for any project remote that Mqaphi is explicitly allowed to push to.

The default mailbox is `King23Melo/chatgpt-vscode-bridge`, and the default authorized task author is `King23Melo`. These can be changed in VS Code settings.

## Task-scoped autonomy

An immutable assignment authored by the authorized user is the authorization boundary for the routine operations, paths, scripts and Git actions explicitly listed in that assignment. Mqaphi does not ask for a separate approval for every file or command.

Within an assignment, Mqaphi can:

- Inspect workspace files, search source and review Git state/diffs.
- Create new files and replace specified files using expected-SHA-256 checks.
- Run an explicitly named npm script that exists in the selected workspace's `package.json`. Script names must use only letters, numbers, colon, period, underscore and hyphen.
- Install dependencies using the fixed `npm install --no-audit --no-fund` operation.
- Create local feature branches, stage only listed paths and commit only listed paths.
- Push the exact current commit only to the locally configured origin, from a non-protected branch, after revalidating the branch, origin and commit SHA. Force-push is never used.

Up to three parent assignments can execute concurrently. Each assignment executes its own steps sequentially. Read-only operations may overlap; validation, file writes and Git mutations are serialized through one shared mutation lock. Concurrent assignments share one workspace and Git working tree; they do not receive isolated worktrees.

## Approval and safety boundaries

Interactive approval remains required for:

- Restoring a file from a Mqaphi-managed backup.
- Destructive or data-loss actions.
- Project scripts whose names indicate deployment, release/publication, migration, reset, drop, truncate, wipe or destruction.
- Protected-branch integration, release publication, production deployment, credential/permission changes and assignment-scope expansion.

No unrestricted shell command, arbitrary file deletion, force-push, merge, secret-file access or production deployment tool is exposed. Workspace path validation, secret-file denial, durable checkpoints, dependency checks and audit records remain active.

Standalone mutating tasks outside an immutable assignment may still request approval. The no-per-step-approval rule applies to routine actions explicitly listed inside an authorized assignment.

## Assignment review commands

Post these comments on the relevant mailbox issue as the configured Lead Engineer:

- `/mqaphi accept <assignmentId>` — accept agent-succeeded work.
- `/mqaphi reject <assignmentId> -- <reason>` — reject work and invalidate its dependent assignments.
- `/mqaphi resolve <assignmentId> resume` — resume a failed assignment from its last durable completed-step checkpoint.
- `/mqaphi resolve <assignmentId> cancel` — cancel a failed assignment and release its held slot.

Legacy `/bridge` command aliases remain accepted for compatibility.

A successful Mqaphi report is not the same as Lead Engineer acceptance. Failed assignments retain their logical slot until explicitly resolved. Dependent work remains blocked until its prerequisites reach the required success state.

## Troubleshooting

- Use **Mqaphi: Show Status** and inspect the **Mqaphi** Output channel.
- If startup is skipped, verify that a workspace is open and the mailbox token exists in VS Code SecretStorage.
- If the agent exits, inspect the Output channel for its exit code and error.
- If an approval is required, the local VS Code modal is the approval surface. If no modal appears, inspect the Output channel and report the exact task/issue.
- Do not change the configured workspace or allowed Git remote during an active assignment.

Internal command IDs and configuration keys retain their legacy `theBridge.*` names so existing settings and tokens survive the product rename.
