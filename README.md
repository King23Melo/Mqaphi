# Mqaphi

Mqaphi is an autonomous local engineering agent for VS Code workspaces and software projects. ChatGPT acts as Lead Engineer: it defines architecture, work packages, dependencies and acceptance criteria. Mqaphi executes those bounded assignments in the selected local workspace and reports durable evidence back to ChatGPT.

## Architecture
1. ChatGPT creates an immutable, structured assignment in the private GitHub mailbox.
2. The VS Code extension starts the bundled Mqaphi mailbox agent.
3. Mqaphi polls GitHub Issues at a controlled interval and accepts only tasks from the configured GitHub actor.
4. Mqaphi executes the supplied steps in order inside the selected workspace.
5. Results, checkpoints, validation output and Git evidence are posted as issue comments for ChatGPT to review.
6. The assignment envelope itself authorizes routine in-scope engineering actions; the user is not prompted for every file or command.

## Task-scoped autonomy
Within an immutable assignment authored by the authorized user, Mqaphi may:
- Inspect workspace files, search source, review Git state and diffs.
- Create new files and replace specified files using expected-SHA-256 checks.
- Install project dependencies using the fixed `npm install --no-audit --no-fund` operation when explicitly included in an assignment.
- Run explicitly named project npm scripts that exist in `package.json`; script names are limited to letters, numbers, colon, period, underscore and hyphen.
- Create local feature branches, stage only listed paths and commit only listed paths.
- Push the current commit to the exact locally configured origin when the branch is non-protected and the origin, branch and commit SHA are revalidated. Force-push is never used.

Interactive approval remains required for backup restoration, destructive/data-loss actions, and explicitly named npm scripts whose names indicate deployment, release/publication, migration, reset, drop, truncate, wipe or destruction. Protected-branch integration, release publication, production deployment, credential/permission changes and assignment-scope expansion remain outside autonomous scope.

## Supported operations
- `workspace.status`, `workspace.list`, `workspace.read`, `workspace.search`, `git.diff`
- `workspace.validate` — run an explicitly named script defined in `package.json` using a safe script name; assignment-scoped execution is pre-authorized.
- `workspace.install` — fixed npm dependency installation; assignment-scoped execution is pre-authorized and may update `package-lock.json` and `node_modules`.
- `workspace.create`, `workspace.write` — bounded file operations; assignment-scoped execution is pre-authorized.
- `workspace.restore` — backup restoration; interactive approval remains required.
- `assignment.execute` — up to three parent assignments concurrently; each contains 1–20 explicit sequential steps. Mqaphi executes the plan; ChatGPT remains responsible for architecture and work breakdown.
- `git.create_branch`, `git.commit`, `git.push` — assignment-scoped operations with explicit paths, exact origin allowlisting and protected-branch checks.

No unrestricted shell, file deletion, force push, merge, secret-file access or production deployment tools are exposed. Concurrent assignments share one workspace and one Git working tree. Read-only operations may overlap; validation, writes and Git mutations use a global exclusive lock. Assignments do not receive isolated worktrees.

## Install and start
1. Install the final validated Mqaphi Windows VSIX after the consolidated engineering and qualification cycle.
2. Open the project workspace Mqaphi should work in (Arvelo is the planned deployment workspace).
3. Run **Mqaphi: Connect GitHub Mailbox** once and enter a fine-grained token restricted to the mailbox repository, with Issues read/write and Metadata read-only.
4. The token is stored in VS Code SecretStorage. Connecting starts Mqaphi automatically.
5. On later VS Code activations, Mqaphi automatically restarts mailbox polling when a workspace is open and the stored token is available.

The mailbox agent is bundled inside the VSIX. A separate source checkout or copy/paste of code is not required. Git and Node/npm are still needed for local Git and project test commands.

See `docs/WINDOWS_SETUP.md`, `docs/MAILBOX_PROTOCOL.md`, and `docs/THREAT_MODEL.md`.

## Developer build
Requirements: Node.js 22+, npm 10+.

From the repository root:
- `npm install`
- `npm run validate`
- `npm run build --workspace=the-bridge-vscode`
- `npm run package --workspace=the-bridge-vscode`

The build compiles the mailbox agent and bundles it inside the VSIX. Internal package/workspace identifiers are retained for upgrade compatibility.

## Limits
- Local task execution does not consume GitHub Actions minutes.
- The mailbox uses GitHub REST API requests and is subject to GitHub API rate limits.
- Polling uses ETags and a controlled interval; tasks wait in GitHub while the computer is offline.
- No paid hosting or public inbound network listener is required.

## Arvelo M0/A0 execution gate

Arvelo work is blocked until the selected local repository passes M0 and A0:
1. Run **Mqaphi: Verify Arvelo Workspace (M0) and Accept A0** from the Command Palette.
2. M0 is read-only. It verifies the selected folder is the repository root, requires origin `ketoecrafts/Arvelo-testing`, and records the exact workspace path, origin, branch, HEAD SHA, complete porcelain working-tree status, and complete untracked-file inventory.
3. Review the evidence displayed by Mqaphi. A0 is stored only after the explicit **Accept A0** action. Closing the prompt or failing any M0 check leaves the gate unaccepted.
4. Before each mailbox task **and immediately before every atomic operation/assignment step**, the local agent independently rechecks the Git repository identity and active canonical workspace root. The production `melusin90-pixel/Arvelo` remote is always rejected. The testing remote is rejected unless A0 was accepted for the same canonical workspace root and the origin still matches. This catches origin drift between steps, including while a step waits for the serialized mutation lane.
5. Changing the workspace root or Git origin invalidates the effective acceptance. Run M0/A0 again after changing either.

M0 does not modify files, stage changes, switch branches, or alter Git state. It records the initial evidence; later task execution is still constrained by assignment-level workspace identity and lifecycle checks. CI success alone never grants A0 or authorizes Arvelo execution.

## Arvelo deployment boundary
Mqaphi is intended to work on the Arvelo project after the next consolidated installation. Open the intended Arvelo workspace in VS Code and configure the exact Account B testing origin before task-scoped pushes are used. Mqaphi and ChatGPT will continue development and qualification while Mqaphi works on Arvelo. Do not share production credentials or access data outside the selected workspace.
