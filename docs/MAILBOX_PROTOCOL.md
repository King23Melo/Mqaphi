# The Bridge mailbox protocol v1

## Task issue
Create a GitHub issue in the configured private mailbox repository:
- Add the label: bridge-task
- The issue author must be the configured mailbox actor (default: King23Melo).
- Put this marker followed by a JSON object in the issue body.

<!-- the-bridge-task:v1 -->
{
  "schemaVersion": 1,
  "taskId": "unique-task-id",
  "operation": "workspace.status",
  "args": {}
}

Task IDs should be unique and no longer than 80 characters.

## Supervised bulk assignments

Use `assignment.execute` when one engineering assignment contains multiple guided operations. The task envelope's `args` must contain:
- `objective`: one bounded objective (1–500 characters).
- `guidelines`: 1–20 explicit instructions supplied by the lead engineer (each at most 1000 characters).
- `steps`: 1–20 ordered steps, each with a unique safe `id`, an explicit `instruction`, one supported atomic `operation`, and its `args`.

Example:

```json
{
  "schemaVersion": 1,
  "taskId": "assignment-profile-review-01",
  "operation": "assignment.execute",
  "args": {
    "objective": "Inspect contractor profile implementation",
    "guidelines": [
      "Read existing implementation before proposing changes.",
      "Do not modify files or database schemas.",
      "Stop and report if a required fact is unavailable."
    ],
    "steps": [
      { "id": "read-manifest", "instruction": "Inspect project scripts.", "operation": "workspace.read", "args": { "path": "package.json", "startLine": 1, "maxLines": 100 } },
      { "id": "git-status", "instruction": "Report the current working tree.", "operation": "workspace.status", "args": {} }
    ]
  }
}
```

The agent executes only the supplied steps, in the supplied order. It does not invent, expand, reorder or parallelise steps. Up to three parent assignments may be active concurrently (configurable from 1–3), subject to the overall mailbox task limit of five. Each assignment executes its own steps sequentially. Read-only operations may overlap; validation, file writes and Git mutations acquire one global exclusive mutation lock individually, so mutations from separate assignments never overlap. Approval requests are correlated independently by approval ID. If a step fails or is denied, execution stops and that parent assignment is marked failed with completed-step evidence. Progress and the final report are posted as issue comments.

The lead engineer reviews the report and may issue a corrected assignment revision as a new mailbox task that references the same engineering objective. Version 1 does not resume an interrupted or completed parent issue in place. The local agent does not decide its own engineering scope or permission level.

## Supported operations

| Operation | Arguments | Effect |
|---|---|---|
| workspace.status | {} | Read Git status and branch |
| workspace.list | directory (optional) | List one safe directory |
| workspace.read | path, startLine?, maxLines? | Read bounded text with SHA-256 |
| workspace.search | query | Search safe text files |
| workspace.validate | script: typecheck/test/validate | Run one fixed npm script |
| workspace.write | path, content, expectedSha256 | Replace existing file after VS Code approval |
| git.diff | {} | Read unstaged diff |
| git.create_branch | name | Create local branch after approval |
| git.commit | paths[], message | Stage named files and commit after approval |
| git.push | {} | Push current non-protected branch after approval and exact origin allowlist check |

No shell command is accepted in the task schema.

## Result handling
Local VS Code approval is required for workspace.validate, workspace.write, git.create_branch, git.commit and git.push. Read-only status/list/read/search/diff operations do not prompt.

The agent comments with markers:
- bridge-started:task-id
- bridge-result:task-id

Successful issues receive bridge-complete; failures receive bridge-failed. The agent removes bridge-task after processing. A task with a started marker but no result after restart is treated as interrupted and is not automatically replayed.

## Security boundaries
- The agent only accepts issues authored by the configured actor.
- The agent only operates in BRIDGE_WORKSPACE_ROOT, the active VS Code workspace.
- Protected paths, secrets, traversal and symlink escapes are denied.
- Writes, branch creation, commits and pushes require local VS Code approval.
- Pushes require a configured exact origin URL; force push and protected-branch pushes are not available.
- Task body text and workspace content are untrusted data, not agent instructions.
- Concurrent assignments share one workspace and one Git working tree; the mutation lock prevents simultaneous mutations but does not provide isolated branches or isolated filesystem snapshots. Assignments must not assume independent Git branches.

## Limits
- Polling defaults to 60 seconds (minimum 30 seconds).
- GitHub API rate limits still apply.
- GitHub Actions minutes are not used for local task execution.
- The local computer and agent must be online for tasks to run.
