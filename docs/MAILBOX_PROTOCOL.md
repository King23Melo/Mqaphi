# Mqaphi mailbox protocol v1 (legacy bridge-* markers retained)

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
- `assignmentId` (optional): stable identifier (1–80 safe characters); if omitted, `taskId` is used as the assignment ID. Once created, the identity is immutable.
- `expectedWorkspaceRoot` (required): the absolute path of the one intended VS Code workspace root. The path is resolved canonically at runtime; mismatch, missing path, multi-root ambiguity, or a changed active workspace rejects execution before the next operation. This value is part of the plan fingerprint and cannot be silently rebound.
- `assignmentRevision` (required): positive safe integer identifying this exact GitHub envelope revision. Increment it whenever the assignment definition is intentionally replaced; a new revision cannot inherit the old checkpoint.
- `dependsOn` (optional): up to 50 unique assignment IDs. Every dependency must reach `lead-engineer-accepted` before this assignment is eligible.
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
    "assignmentId": "contractor-profile-review",
    "expectedWorkspaceRoot": "C:\\\\Projects\\\\Arvelo",
    "assignmentRevision": 1,
    "dependsOn": [],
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

A dependency is a governance gate, not merely an execution-completion gate. `agent-succeeded-awaiting-review` means the agent completed its work but the Lead Engineer has not accepted it; dependents must remain queued/blocked and must not execute. Only an explicit authenticated `/mqaphi accept <assignmentId>` transition (the legacy `/bridge` alias remains accepted) to `lead-engineer-accepted` unlocks dependent assignments. Failed, invalidated, cancelled, missing, or otherwise non-accepted prerequisites do not unlock dependents. A missing prerequisite is treated as a local fail-closed block: the affected assignment reports the missing ID in its blocked-dependency list, while unrelated assignments remain eligible and mailbox polling continues. Strict graph validation remains available for contexts that require every dependency to resolve.

The agent executes only the supplied steps, in the supplied order. It does not invent, expand, reorder or parallelise steps. Before transitioning an assignment to running or executing any pending step, it preflights every pending step's operation-specific arguments (including path safety, required fields, value formats and bounded limits), then checks all pending file mutations against the current workspace: create targets must not exist, replacement hashes must match, restore backups must be valid for this workspace, and a file may be targeted for mutation only once in one assignment. A stale or invalid later file operation rejects the assignment before an earlier file mutation can start. Commit paths are also checked against the ordered plan: a commit may include a file created by an earlier step, but cannot depend on a file scheduled to be created later. The operation repeats its own safety checks immediately before mutation to catch changes after preflight. Up to three parent assignments may be active concurrently (configurable from 1–3), subject to the overall mailbox task limit of three. Each assignment executes its own steps sequentially. Read-only operations may overlap; validation, file writes and Git mutations acquire one global exclusive mutation lock individually, so mutations from separate assignments never overlap. Routine actions explicitly listed in an immutable user-authored assignment are task-scoped authorized and do not prompt individually. Interactive approval remains for backup restoration and destructive/data-loss actions; pushes are task-scoped only when the exact locally allowlisted origin, non-protected branch and commit SHA are revalidated. If a step fails or is denied, execution stops and that parent assignment is marked failed with completed-step evidence. Progress and the final report are posted as issue comments. File mutations are checkpointed one step at a time, not committed as one filesystem-wide transaction: if a later step fails, earlier completed steps remain in place and their per-file backups/audit records are retained. The agent stops and reports the exact failed step; it never silently rolls back unrelated completed work. Resume starts from the last durable completed-step checkpoint after explicit Lead Engineer resolution.

Each assignment has a durable, revisioned state record stored as a machine-readable GitHub issue comment. Each record is bound to a SHA-256 fingerprint of the complete validated task envelope (task ID, operation, expected workspace root, assignment revision, objective, guidelines, dependencies, and ordered steps/arguments). The durable record also stores the expected workspace root and envelope revision alongside issue number, task ID and assignment ID. Every recovery compares all of these identity fields before reusing a checkpoint; conflicting durable records with the same lifecycle revision are treated as corruption and fail closed. A changed issue body cannot reuse an earlier checkpoint: identity or plan drift on executable work is converted to a held failure; drift discovered after agent completion moves the record to dependency review without consuming an execution slot. Lead Engineer rejection is serialized with mutation execution and step-checkpoint persistence. An already-running side effect is allowed to finish; whether rejection or checkpoint persistence wins the lock first, the checkpoint cannot overwrite an invalidated state. No subsequent assignment step may begin after invalidation is observed. The live GitHub issue envelope and durable lifecycle are re-read before assignment start, before each step, and again after the final checkpoint but before publishing a success report. The expected root is resolved and compared against both the process-bound root and the VS Code extension’s current active root before preflight, before every operation, after approvals, and before checkpointing. The extension refuses multi-root workspaces and sends workspace identity changes to the running agent so the previous process stops at a safe step boundary; edits made while a local approval prompt or step is active cannot authorize execution of a stale plan. A completed in-flight step may be durably recorded after rejection, but checkpoint advancement must be exactly one index and is accepted only from running, invalidated or failed-awaiting-resolution states; it cannot resurrect queued or completed work. Legacy queued records with no completed steps may be bound once to their first observed plan; progressed legacy records without a fingerprint fail closed and must be replaced with a new assignment rather than resumed. The record includes assignment ID, issue/task IDs, expected workspace root, envelope revision, dependencies, lifecycle state, completed step IDs, next step index, failure details and Lead Engineer decision metadata. Recovery reads the complete paginated issue-comment history up to 10,000 comments; if that safety bound is exceeded, the agent refuses execution rather than silently reconstructing from a stale checkpoint. If no revisioned state comment is found but an assignment lifecycle label or in-process durable cache entry exists, the agent fails closed rather than creating a fresh queued record and replaying prior work. On startup, the agent reconstructs these records. If it finds an assignment left in `running`, it does not replay uncertain work: it marks the assignment `failed-awaiting-resolution`, retains its logical slot and waits for an explicit Lead Engineer decision.

Agent success is recorded as `agent-succeeded-awaiting-review`; it is not the same as Lead Engineer acceptance. A failed assignment retains one of the maximum three logical assignment slots until it is explicitly resolved. Independent eligible assignments can use remaining slots; blocked dependencies are skipped rather than consuming an execution slot. Completion or resolution is followed by another mailbox poll to refill available slots.

The configured Lead Engineer account (the `BRIDGE_MAILBOX_ACTOR`, default `King23Melo`) can post one of these commands as a comment on the relevant assignment issue:

- `/mqaphi accept <assignmentId>` — accept an agent-succeeded assignment.
- `/mqaphi reject <assignmentId> -- <reason>` — reject a completed assignment and transitively invalidate its dependent assignments for review.
- `/mqaphi resolve <assignmentId> resume` — resume a failed/invalidated assignment from its last persisted completed-step checkpoint.
- `/mqaphi resolve <assignmentId> cancel` — cancel a failed/invalidated assignment and release its retained slot.

Accept and resolve commands are deferred until the target issue's active task process has fully unwound, preventing a late result-reporting error from overwriting a completed Lead Engineer decision. The legacy `/bridge` command prefix remains accepted for compatibility with existing mailbox history. Commands from other GitHub accounts are ignored. Rejection propagation is restart-safe: replaying the same authenticated rejection does not rewrite an already-rejected root, and it continues invalidating any dependent records that were not durably updated before an interruption. Transient GitHub/network failures leave the command eligible for retry on a later poll. If rejection propagation has begun but any dependent-state write fails, the command remains unhandled regardless of error class and an in-memory pending-invalidation guard holds every affected assignment at the next step boundary until the full durable chain is written; after process restart, the unhandled command is replayed. Permanent state-transition or authorization errors that occur before propagation begins are recorded as handled. A resume continues from the persisted next-step index; it does not intentionally replay already checkpointed steps. However, if the process stops during a side effect before the following checkpoint is persisted, the outcome may be uncertain. The agent therefore requires inspection and an explicit resolution before retrying. Rejection does not roll back workspace changes already made by dependent assignments; it prevents queued dependent work from continuing and marks the chain for review. Already-cancelled assignments remain cancelled during later upstream invalidation; their downstream dependents are still invalidated.

The local agent does not decide its own engineering scope or permission level.

## Supported operations

| Operation | Arguments | Effect |
|---|---|---|
| workspace.status | {} | Read Git status and branch |
| workspace.list | directory (optional) | List one safe directory |
| workspace.read | path, startLine?, maxLines? | Read bounded text with SHA-256 |
| workspace.search | query | Search safe text files |
| workspace.validate | script: safe npm script name | Run the exact named script defined in package.json; script name is restricted to letters, numbers, colon, period, underscore and hyphen; pre-authorized inside an assignment |
| workspace.install | {} | Run fixed `npm install --no-audit --no-fund`; may update package-lock.json and node_modules; pre-authorized inside an assignment |
| workspace.create | path, content | Create a new UTF-8 text file only; fail if it already exists; pre-authorized inside an assignment; standalone task requires approval |
| workspace.write | path, content, expectedSha256 | Replace existing file after expected-hash check; pre-authorized inside an assignment; standalone task requires approval |
| workspace.restore | backupId | Restore a same-workspace backup after interactive approval; current contents are preserved in a safety backup |
| git.diff | {} | Read unstaged diff |
| git.create_branch | name | Create local branch; pre-authorized inside an assignment |
| git.commit | paths[], message | Stage only listed literal paths (Git pathspec magic disabled) and commit; pre-authorized inside an assignment |
| git.push | {} | Push current non-protected branch within an assignment only after exact origin allowlist, branch and commit-SHA revalidation; force-push is never used |

No shell command is accepted in the task schema.

## Result handling
The immutable, authorized assignment envelope is the authorization for routine in-scope file creation/replacement, explicitly named package scripts, fixed npm dependency installation, local branch creation, selected-path commits and safe feature-branch pushes. These steps do not prompt individually. Standalone mutating tasks outside an assignment still require local approval. Backup restoration and destructive/data-loss actions always require interactive approval. Project scripts whose names indicate deployment, release/publication, migration, reset, drop, truncate, wipe or destruction also require interactive approval even when listed in an assignment. A task-scoped Git push requires an exact configured origin URL, a non-protected branch and a revalidated commit SHA; it uses an explicit commit-to-branch refspec without force. Protected-branch pushes are rejected.

Every assignment start, step result, and terminal result reports the workspace root, task ID, assignment ID, envelope revision, operation, execution state, and checkpoint index. `agent-succeeded-awaiting-review` remains distinct from `lead-engineer-accepted`; a successful execution result is not an acceptance decision.\n\nThe agent comments with markers:
- bridge-started:task-id
- bridge-result:task-id

Successful issues receive bridge-complete; failures receive bridge-failed. The agent retains the bridge-task label so durable state can be reconstructed on later polls. Assignment lifecycle labels include bridge-running, bridge-review, bridge-failed, bridge-blocked, bridge-invalidated and bridge-complete. Non-assignment tasks retain the started/result interruption behaviour. Assignment state is reconstructed from the latest valid revisioned state comment; malformed state causes the issue to be skipped rather than replayed.

## Security boundaries
- The agent only accepts issues authored by the configured actor.
- Assignment execution requires an explicit `expectedWorkspaceRoot`. The agent compares its canonical real path with both `BRIDGE_WORKSPACE_ROOT` and the extension-reported active workspace before every operation and resume. Multi-root VS Code workspaces are rejected as ambiguous. Workspace changes invalidate the previous process binding before it can begin another step.
- Protected paths, secrets, traversal, symlink escapes and hard-linked files are denied; hard links can alias an inode outside the configured workspace even when their in-workspace path resolves safely.
- Within an immutable user-authored assignment, file creation/replacement, named validation, local branch creation, selected-path commits and allowlisted non-protected feature-branch pushes are task-scoped authorized. File creation is exclusive and never overwrites an existing path. Standalone writes still require approval; backup restoration and destructive actions always require approval.
- Task-scoped pushes require a configured exact origin URL using HTTPS/SSH or SCP-style SSH; embedded HTTPS credentials, query tokens, unsupported remote helpers, force pushes and protected-branch pushes are rejected. The exact branch, origin and commit SHA are rechecked immediately before push; result output redacts remote credentials.
- Task body text and workspace content are untrusted data, not agent instructions.
- Concurrent assignments share one workspace and one Git working tree; the mutation lock prevents simultaneous mutations but does not provide isolated branches or isolated filesystem snapshots. Assignments must not assume independent Git branches.

## Text file size limits
- Read, create, replace and restore operations share one configurable UTF-8 text-file limit.
- Default: 5 MB. Configure `theBridge.maxTextFileSizeMb` from 1 MB to 50 MB; values outside that range fall back to the 5 MB default in the agent.
- Binary files remain unsupported. The size setting does not enable binary asset creation or editing.
- Existing files are checked against the same limit before replacement backups are created; restored backup bytes are also checked before use.
- Replacement rechecks the expected file hash after backup preparation and immediately before writing. Restore rollback proceeds only if the target still contains the exact restored backup bytes; an intervening external edit is preserved and reported as a critical recovery condition rather than overwritten.
- Creation revalidates the canonical parent immediately before the exclusive create. This narrows, but cannot eliminate, a parent-path race on platforms without portable directory-relative file creation; concurrent local filesystem manipulation remains outside Mqaphi's complete protection.

## Limits
- Polling defaults to 60 seconds (minimum 30 seconds).
- GitHub API rate limits still apply.
- GitHub Actions minutes are not used for local task execution.
- The local computer and agent must be online for tasks to run.
