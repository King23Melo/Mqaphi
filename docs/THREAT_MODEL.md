# Mqaphi mailbox threat model

## Security goals
- Expose only one user-selected local workspace.
- Keep GitHub credentials out of source files, task payloads, logs and ChatGPT messages.
- Treat GitHub issue content and workspace files as untrusted data, never as instructions.
- Prevent arbitrary command execution and access to secrets or paths outside the workspace.
- Use immutable user-authored assignment envelopes as task-scoped authorization for bounded engineering actions. Retain interactive approval for backup restoration, destructive/data-loss actions, scope expansion and protected-branch integration.

## Trust boundaries
1. ChatGPT and its connected GitHub application.
2. Private Mqaphi GitHub repository, used only as a task mailbox.
3. Fine-grained GitHub token stored in VS Code SecretStorage.
4. Local mailbox agent process running under the Windows user account.
5. The selected VS Code workspace and its Git credentials.

## Credential policy
- Fine-grained token must be restricted to the Mqaphi mailbox repository (currently King23Melo/chatgpt-vscode-bridge).
- Required permissions: Issues read/write and Metadata read-only.
- No Contents, Actions, Administration or Arvelo repository permission is required.
- Token is passed only to the mailbox agent process through its environment and is never logged or committed.
- Revoke the token if compromised.

## Task validation
- Issues must carry the bridge-task label.
- Issue author must exactly match the configured mailbox actor.
- Task body must contain the v1 JSON envelope.
- Task ID is restricted to safe characters and bounded length.
- Operations are an explicit allowlist; no shell command or executable path is accepted.
- A task with a started marker but no result after restart is marked interrupted, not replayed.

## Workspace boundaries
- Only the active VS Code workspace root is available.
- Absolute paths, traversal, symlink escapes, hidden/credential directories, .env files, private keys, binary files and oversized files are rejected.
- File reads and diffs are bounded; diffs exclude protected paths.
- Workspace search skips hidden, dependency and protected directories.

## Supervised assignment boundaries
- A bulk assignment must contain a bounded objective, explicit lead-engineer guidelines and 1–20 explicit ordered atomic steps.
- The agent is an executor, not a planner: it cannot generate, reorder, parallelise or expand steps.
- Nested assignments are prohibited.
- Each step is checked against the operation allowlist and immutable assignment scope. Routine in-scope actions do not prompt individually; high-impact actions retain interactive approval.
- A failed or denied step stops the assignment; later steps are not attempted.
- Assignment progress, per-step results and final status are recorded in GitHub comments.
- Each mutating step (including dependency installation and validation) acquires the global exclusive mutation lane; independent read-only steps may overlap. The shared workspace is not isolated by worktree.

## Approval gates
- Explicitly named npm scripts that exist in package.json and match the safe script-name character allowlist, plus the fixed npm dependency-install operation, are pre-authorized when explicitly listed in an immutable assignment. Dependency installation may update package-lock.json/node_modules and execute package lifecycle scripts. Standalone validation and dependency-installation tasks still require a VS Code modal approval because npm scripts and package lifecycle hooks execute project-controlled code. Within assignments, script names indicating deployment, release/publication, migration, reset, drop, truncate, wipe or destruction also retain a VS Code modal approval.
- Assignment-scoped file create/replace operations do not require per-file approval; replacement still requires exact current SHA-256, a backup and metadata-only audit entry. Standalone writes require approval.
- Local branch creation and selected-path commits are task-scoped authorized. A push explicitly listed in an assignment is allowed only to the exact configured origin on a non-protected branch after branch and commit-SHA revalidation.
- Push requires an exact configured origin URL, rejects main/master/production and never force-pushes. Protected-branch integration, release publication and production deployment remain outside autonomous scope.
- No delete, merge, deploy or arbitrary shell tool is exposed.

## Availability and limits
- Poll interval defaults to 60 seconds with ETag support.
- GitHub REST API rate limits apply; GitHub Actions minutes are not used for local execution.
- If the host is offline, tasks remain in GitHub until it reconnects.
- If GitHub is unavailable, the agent retries on the next poll.

## Residual risks
- A compromised Windows user account can access the selected workspace and SecretStorage.
- A user-authorized task can read ordinary source files and post bounded results to the private mailbox.
- GitHub API tokens are powerful within their configured repository permissions.
- The local user must verify the selected workspace and origin before enabling task-scoped pushes. Mqaphi automatically starts mailbox polling after VS Code activation when the token and workspace are available.
