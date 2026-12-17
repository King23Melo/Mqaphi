# Mqaphi 0.11.3 — Workspace Containment Contract

**Status:** Proposed engineering contract; not implementation evidence  
**Parent blocker:** [#169](https://github.com/King23Melo/chatgpt-vscode-bridge/issues/169)  
**Platform workstreams:** [#171 Linux Landlock](https://github.com/King23Melo/chatgpt-vscode-bridge/issues/171), [#172 Windows AppContainer](https://github.com/King23Melo/chatgpt-vscode-bridge/issues/172)  
**Qualification branch:** `qualification/mqaphi-0.11.3-testing-toolchain`  
**Release disposition:** HOLD

## 1. Security objective

An assignment selected for workspace `W` must not read or mutate filesystem objects outside the exact workspace directory object approved for that assignment, even if another process concurrently renames, replaces, links, or redirects pathname components.

The security boundary must be enforced by the operation that opens or mutates the object, not by a prior pathname check. Repeating `realpath`, `lstat`, or `stat` immediately before a path-based operation is not an acceptable substitute.

## 2. Threat model

Assume an untrusted or concurrently executing process can modify directory entries beneath the selected workspace and, where the host permissions allow it, its parent directory while Mqaphi is running.

The attacker may attempt:
- Parent-directory rename/replacement between validation and use.
- Symlink, junction, mount-point, or other reparse-point substitution.
- Hard-link aliasing to an object also reachable outside the workspace.
- Target replacement between content/precondition verification and mutation.
- Path traversal, alternate data streams, case/normalization aliases, or special filesystem namespaces.
- Redirecting Git/npm working directories or their descendant processes outside the selected workspace.

The threat model does **not** assume that a pathname remains bound to the same filesystem object after validation.

## 3. Required common contract

### 3.1 Workspace binding
- Resolve the selected workspace and obtain a stable OS object reference before accepting assignment work.
- Record the canonical display path, platform object identity, filesystem/device identity where available, and policy version.
- Bind each assignment envelope and durable checkpoint to that workspace identity, not merely to a string path.
- Re-check the active VS Code workspace at dispatch, but do not treat that check as a replacement for OS-level object binding.
- If the selected root is renamed, replaced, unavailable, or cannot be identity-verified, stop and require explicit rebind/recovery. Never silently switch to a path-equivalent directory.

### 3.2 Filesystem operations
All operations must use the same containment boundary:
- List/search: enumerate through verified directory handles and reject links/reparse traversal.
- Read: open relative to a verified parent handle, with no-follow semantics; verify the opened object identity and regular-file type before reading.
- Create: perform exclusive creation relative to the verified parent handle; never check then path-write.
- Replace: open and verify the current target, bind expected identity and content preconditions to that object, create a safe temporary object in the same verified directory, and perform handle/descriptor-relative replacement.
- Restore: treat backup verification and destination replacement as one guarded operation; verify backup identity/content and destination preconditions before handle-relative replacement.
- Cleanup: delete temporary objects relative to the same trusted directory handle. Cleanup failure must be reported and must not trigger path-based fallback.

A path string may be retained for display and audit, but it must not become the authority for a later filesystem mutation.


### 3.2.1 Operation-specific namespace guarantees

The common API must distinguish **exclusive create** from **conditional replace**. They are not interchangeable and must not share an assumed safety guarantee.

| Operation | Required commit-time condition | Disposition until proven |
|---|---|---|
| `workspace.create` | The destination name is absent at the instant of an exclusive, parent-handle-relative create. Existing names, including links/reparse entries, cause rejection. | May be enabled only after the platform prototype proves atomic no-replace creation against the retained parent object. |
| `workspace.write` / replace | The destination name still refers to the exact object whose identity/content preconditions were verified, at the instant the replacement commits. | **Fail closed** unless the platform proves an atomic conditional-replace transaction or an OS-enforced namespace-exclusion mechanism. |
| `workspace.restore` | Both the verified backup object and the destination precondition remain bound through the commit; no attacker-substituted backup or destination may be consumed. | **Fail closed** until the same conditional-replace guarantee is proven for restore. |
| temporary cleanup | The entry being deleted is the exact temporary object created by this operation, addressed through the retained parent handle. | Never delete by a reconstructed path; if identity cannot be established, report cleanup failure and leave the object untouched. |

A retained parent directory handle prevents a parent-path redirection, but **does not by itself make replacement conditional on the target name's previously observed identity**. A target file handle identifies an object; it does not automatically reserve the directory entry that names that object.

The platform prototype must therefore demonstrate one of these mechanisms before replace/restore can be accepted:

1. A kernel-enforced conditional namespace operation that compares the expected target identity as part of the commit; or
2. An OS-enforced exclusive namespace-ownership boundary that prevents every untrusted concurrent writer from changing the relevant directory entry for the entire verify-to-commit interval.

Advisory locks, in-process mutexes, repeated `stat`/`realpath`, and post-rename verification are not sufficient against a non-cooperating process with directory write access. A rollback after discovering a target swap is also not equivalent to an atomic conditional commit.

If neither mechanism can be proven on a supported platform, replace and restore remain unavailable on that platform. The team must not silently weaken the stated threat model or reclassify a best-effort operation as secure. Any proposed narrowing of the threat model requires explicit security review and approval in #189 and #169.

The Linux prototype must explicitly resolve the target-swap case; `openat2` plus `renameat2` alone is not accepted as proof of conditional replacement. The Windows prototype must prove the complete `NtCreateFile`/handle-relative rename transaction, including whether share-mode exclusion actually prevents every relevant competing rename/delete case on each supported filesystem. API availability or documentation alone is not qualification evidence.



### 3.2.2 Parent-directory ancestry must remain bound to the workspace

A retained parent directory handle proves the identity of that directory object. It does **not** prove that the directory remains beneath the retained workspace root after the handle is obtained. A concurrent process may rename a checked child directory out of the workspace tree while the agent still holds a valid handle to it. A subsequent handle-relative create, replace, restore or cleanup could then mutate an object that is no longer inside the selected workspace.

Therefore every mutating operation must prove both:
- the parent handle identifies the exact directory object resolved beneath the selected workspace root; and
- that directory cannot be moved outside the selected root between resolution and commit, or the operation is rejected before it can mutate the relocated directory.

A one-time ancestry walk, path-prefix comparison, repeated `realpath`, retained child handle, or Landlock/AppContainer setup alone must not be assumed to close this race. The native implementation must demonstrate an enforceable namespace boundary that prevents an untrusted concurrent process from relocating the relevant directory during the operation, or another kernel-enforced primitive with equivalent semantics.

**Mandatory deterministic race:** after the native boundary resolves and retains a child parent directory but immediately before create/replace/restore/cleanup, a competing process renames that directory outside the selected workspace root and places a replacement directory at the original path. Release the operation. It must fail closed without creating, replacing, restoring, or deleting anything in the relocated outside directory. Verify outside sentinels and directory contents byte-for-byte. Run the same test for both platforms and every supported filesystem.

If ancestry continuity cannot be enforced under the stated threat model, mutations through that directory remain unavailable. This requirement is independent of the target-name conditional-replace requirement in section 3.2.1.



### 3.2.3 Operation state machine

The state machine is normative. A failed gate rejects the operation before the next state. A platform must not skip a state because a pathname was previously validated.

```mermaid
flowchart TD
  A[Assignment received] --> B{Selected workspace identity verified?}
  B -->|No| R[Reject; no filesystem effects]
  B -->|Yes| C{Process sandbox and descendant policy verified?}
  C -->|No| R
  C -->|Yes| D[Resolve parent handle beneath retained root]
  D --> E{Parent ancestry exclusion remains enforceable through commit?}
  E -->|No| R
  E -->|Yes| F{Requested operation}
  F -->|List / search / read| G[Handle-relative read operation]
  G --> H[Verify opened object identity and type]
  H -->|Mismatch| R
  H -->|Verified| S[Return result]
  F -->|Exclusive create| I[Atomic parent-relative no-replace create]
  I -->|Exists / unsupported / uncertain| R
  I -->|Created| J[Record created object identity]
  J --> S
  F -->|Replace / restore| K[Verify target and backup preconditions]
  K --> L{Conditional target commit or exclusive namespace ownership proven?}
  L -->|No| R
  L -->|Yes| M[Create operation-owned temporary object]
  M --> N[Atomic handle-relative commit]
  N -->|Failure / identity uncertain| R
  N -->|Success| O[Verify committed object and record identity]
  O --> S
  F -->|Cleanup| P{Exact operation-owned temp object still bound?}
  P -->|No| R
  P -->|Yes| Q[Handle-relative cleanup]
  Q -->|Failure| T[Report cleanup failure; no path fallback]
  Q -->|Success| S
```

**State invariants:**
- No filesystem mutation occurs before workspace identity, process confinement and parent-ancestry gates pass.
- Exclusive create requires an atomic no-replace primitive; it does not inherit replace semantics.
- Replace/restore require both parent-ancestry continuity and target-name conditional identity. If either is unavailable, reject before creating a temporary object.
- A post-commit identity check is evidence and detection only; it cannot retroactively make a non-conditional commit safe.
- Cleanup operates only on the exact temporary object created by this operation. Never reconstruct a path and retry cleanup after an identity failure.



### 3.2.4 Backup-store namespace, recovery records and restore

The backup store is a separate namespace boundary from the selected workspace and from the live restore destination. Workspace-root identity does not establish backup-store identity or ancestry. Every backup operation must independently bind the backup-store root and every relevant ancestor through the operation's commit or read boundary.

The following requirements apply to backup creation, enumeration, inspection, cleanup, restore and rollback:

- **Store binding:** establish and retain a verifiable identity for the backup-store root, its ancestors, filesystem/volume and a store-generation identifier. Revalidate the binding at each operation boundary using an enforceable object/namespace mechanism; pathname equality or a prior root check is insufficient.
- **Exact-object pair binding:** backup data and its metadata are distinct objects. Bind both exact object identities, their names, content digests, schema/version and the same store generation. A matching pathname or content hash alone does not establish that the object is the one previously enumerated or created.
- **Enumeration-to-open:** enumerate entries relative to the verified store boundary, then open and verify the exact metadata/data objects before trusting them. A replacement between enumeration and open is rejected. Do not treat a reconstructed pathname as continuity evidence.
- **Incomplete pair handling:** data and metadata creation is a multi-object operation unless a qualified primitive proves otherwise. A failure or crash after either object is created but before the pair is durably classified COMPLETE leaves the pair INCOMPLETE/UNAVAILABLE. It must be excluded from restore after restart. Recovery must not promote an incomplete pair merely because both names exist or a digest happens to match.
- **Generation consistency:** metadata and bytes must be verified against one store generation and the exact object identities captured for that generation. Missing, substituted, mismatched, stale or ambiguous generation/object evidence produces INDETERMINATE; the record is unavailable for restore.
- **Cleanup:** delete only the exact operation-owned objects while their store ancestry and object identity remain proven. If identity, generation or ancestry is uncertain, preserve the objects and report cleanup as INDETERMINATE. Never delete by reconstructed pathname or hash equality alone.
- **Restore/rollback:** independently verify the source backup pair and the live destination preconditions. The backup source must remain bound through consumption; the destination must meet the same parent-ancestry continuity and target-name conditional-identity requirements as ordinary replacement. Rollback is another restore transaction and must meet the same requirements. If either side is unproven, restore/rollback remains unavailable and no partial publication is permitted.

Normative backup-record states are:
- `PREPARING`: creation is in progress; never eligible for restore.
- `COMPLETE`: pair metadata and bytes have been verified as exact objects in one store generation and the completion record is durably established by a qualified mechanism.
- `INCOMPLETE` / `UNAVAILABLE`: a crash, partial write, missing pair member or failed validation occurred; permanently excluded from restore unless a separately reviewed recovery procedure re-establishes all identity and generation evidence.
- `INDETERMINATE`: object identity, ancestry, generation or commit outcome cannot be established. Preserve all uncertain objects; do not retry destructive cleanup or restore automatically.

A status label or journal entry is not proof that the corresponding objects remain bound. The implementation must define durable ordering and restart reconciliation without assuming a multi-file transaction that the underlying filesystem has not demonstrated.

**Deterministic qualification hooks (supplemental to #169):**
1. Relocate/replace the backup root and each relevant ancestor after validation, before create, enumerate, inspect, cleanup and restore.
2. Substitute metadata and data entries independently between enumeration and open; verify neither replacement is accepted.
3. Inject failure/crash after data creation, after metadata creation and before durable COMPLETE; restart and prove all incomplete pairs are unavailable.
4. Replace either pair member between verification steps; verify generation/object mismatch returns INDETERMINATE and preserves sentinels.
5. Crash during cleanup and during restore/rollback; verify uncertain objects are preserved and no path-based fallback occurs.
6. Race backup-source substitution and destination target replacement independently at the native pre-commit boundary; verify whole-operation rejection and byte-for-byte sentinel preservation.

These are test specifications, not evidence of execution. They do not weaken or replace #169's three independent native obligations: ancestry continuity, target-name conditional identity and exact-object cleanup.


### 3.3 Process execution
- The mailbox agent must establish the platform sandbox before parsing or dispatching assignments.
- Git, npm, test runners, shell processes and all descendants must inherit the same restricted security context.
- Set working directories through verified handles or a platform primitive whose semantics are proven to bind the directory object; do not rely solely on a validated cwd string.
- Network access must be limited to the documented mailbox service needs where the platform supports enforceable policy.
- The extension host must not perform privileged workspace mutations on behalf of an unsandboxed agent.

### 3.4 Fail-closed behaviour
If the required primitive, kernel/API version, sandbox setup, directory identity, or descendant containment cannot be verified:
- Do not start assignment processing.
- Do not perform workspace mutations.
- Do not silently downgrade to path-based checks.
- Emit a diagnostic containing policy version, platform and failure category, but no secrets or sensitive absolute paths.
- Permit only explicitly reviewed read-only diagnostics that do not cross the unverified boundary.

## 4. Platform implementation decisions to prove

### 4.1 Linux
Evaluate a small native boundary using directory file descriptors and descriptor-relative operations. Candidate mechanisms include `openat2` with `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS`, `O_DIRECTORY`, `O_NOFOLLOW`, and descriptor-relative create/rename/unlink operations.

Landlock is a separate process-confinement layer. Establish its ABI/version requirements, deny-by-default rights, exact workspace grants, minimal runtime/system read grants, temporary/cache requirements, network limitations and child inheritance. Do not grant broad home, repository-parent, or arbitrary temporary-directory access. No unsandboxed fallback.

### 4.2 Windows
Prove a handle-based component walk and mutation contract. Evaluate documented APIs including `CreateFile3` with `FILE_FLAG_DISALLOW_PATH_REDIRECTS` where supported, and handle-relative rename using `SetFileInformationByHandle(FileRenameInfo)` with `FILE_RENAME_INFO.RootDirectory`.

AppContainer is a separate process-confinement layer. Prove dedicated identity creation, exact workspace/runtime ACL grants, required capabilities, network policy, token inheritance for descendants and complete ACL rollback. `FILE_FLAG_OPEN_REPARSE_POINT` alone is not sufficient. Older Windows versions must not silently use weaker pathname fallbacks.

The exact minimum supported Windows build and Linux kernel/Landlock ABI must be recorded after API verification; they are not assumed by this proposal.

## 5. Deterministic adversarial qualification

Tests must inject the race from inside the native boundary at controlled synchronization points, not only before or after the TypeScript call.

For each supported OS, test at minimum:
1. Parent rename/replacement immediately before create.
2. Parent rename/replacement immediately before replace.
3. Target swap after precondition verification.
4. Symlink/junction/reparse substitution for every path component.
5. Hard-link alias attempts.
6. Traversal and platform-specific path aliases.
7. Restore destination replacement and backup substitution.
8. Git/npm child process attempts to access sibling, parent, profile-secret and unrelated-repository paths.
9. Agent restart/recovery while the workspace path has been renamed or replaced.
10. Unsupported kernel/API/sandbox setup failure.

For each attempted escape:
- Keep an outside-workspace sentinel with known bytes and SHA-256.
- Assert the sentinel remains byte-for-byte unchanged.
- Assert no outside file was created, read, truncated, renamed or deleted.
- Capture the operation's fail-closed result and native error category.
- Repeat stress runs with randomized scheduling after deterministic cases pass.

Run on Ubuntu and Windows. Include actual installed-runtime verification of the built VSIX; unit tests alone are insufficient.

## 6. Acceptance gates

The parent issue #169 can be closed only when all are true:
- A reviewed threat model and platform API decision record are approved.
- The native operation contract is implemented without check/use pathname gaps.
- Linux and Windows implementations independently meet the common contract.
- Landlock and AppContainer policies are verified for the agent and descendants.
- Deterministic race-injection and repeated stress suites pass on both OSes.
- Outside-workspace sentinel and access-denial evidence is attached.
- Unsupported-platform behaviour demonstrably fails closed.
- Integrated candidate SHA passes full CI, security audit, mutation, extension-host and VSIX qualification.
- Installed-runtime tests prove the actual packaged extension enforces the same boundary.
- Independent source review confirms no weaker fallback remains.

## 7. Explicit non-claims

This document does not claim that the current TypeScript implementation closes TOCTOU.
It does not claim that Landlock or AppContainer alone closes the mutation race.
It does not approve isolated-workspace mutation, release, or Arvelo execution.
It is a design/acceptance contract only. Implementation and evidence must be attached to the parent and platform issues.


## 8. Historical threat-model addendum — same-user competing processes (16 December 2026; architecture alternatives superseded by §9)

The threat model explicitly includes a non-cooperating process running under the same logged-in OS account as the Mqaphi agent. It may execute concurrently and attempt to change the workspace namespace, alter permissions it controls, race target names, interfere with temporary objects, or act through Git/npm and other descendants.

This adversary is not equivalent to a different unprivileged UID/SID. A design that relies only on ordinary ownership, mode bits, user-modifiable ACLs, advisory locks, process-local mutexes, repeated pathname checks or UI coordination does not establish exclusion against this adversary. In particular, the following previously described candidates are **not accepted as same-user protection by themselves**:

- Linux: a protected ancestor chain is useful only if the competing process cannot exercise the relevant namespace-changing authority. If the interactive user and agent share the UID and that user can change the relevant permissions or invoke equivalent namespace operations, the chain is not a security boundary. A second-UID test alone does not satisfy the same-user adversary requirement.
- Windows: DACLs and retained handles/share modes must be evaluated against processes with the same user token, ownership and available rights. A DACL that the interactive user can rewrite, or a handle/share arrangement that does not prevent all relevant rename/delete paths on the supported filesystem, is not sufficient. A different low-privilege token test alone does not satisfy this requirement.
- Landlock/AppContainer: descendant confinement can restrict the agent's children, but does not automatically restrict a separate same-user process outside that sandbox. Process confinement and namespace exclusion remain separate proofs.

The following are historical architecture candidates, not selected or accepted solutions. The Product Owner subsequently selected explicitly untrusted local staging and human-mediated publication in §9. That selection does not establish a protected staging namespace or same-user resistance within staging. A separately protected execution identity or another OS-enforced primitive would require a new explicit Product Owner decision and independent proof; neither is currently approved.

The product contract must explicitly account for user/VS Code editability, workspace discovery and rebinding, Git/npm caches and temporary directories, mailbox access, credentials, crash/restart recovery, cleanup and controlled import/export. A private staging directory is not accepted merely because its path is obscure or its permissions are initially restrictive.

**Mandatory adversarial qualification:** parent-relocation, target-name swap, temporary-object interference and cleanup races must be initiated by a separate competing process running under the same logged-in user identity, synchronized inside the native boundary at the exact pre-commit point. Verify outside-workspace and competitor-owned sentinels byte-for-byte. Repeat against the actual security token/UID, effective ACLs, filesystem and process tree used by the packaged agent. Record the effective identity and policy evidence. Tests using only another UID/SID are supplemental, not substitutes.

Privileged administrator/root or kernel compromise remains a separately documented boundary. This addendum does not claim resistance to an administrator who can take ownership, alter protected policy, or otherwise override the OS boundary.

**Disposition:** the protected-ancestor/DACL lease candidates remain research hypotheses, not accepted solutions. If same-user namespace exclusion cannot be demonstrated, all affected mutation operations remain fail-closed. This addendum changes the threat model and acceptance criteria; it does not approve native implementation, mutation enablement, release or Arvelo execution.

## 9. Selected execution and publication model — Product Owner decision (17 December 2026)

**Decision:** Option B is selected: untrusted local staging plus independently verified, human-mediated publication. This supersedes the earlier provisional comparison in section 8. Option A (privileged broker) is not approved. Option C (same-user agent relying only on permissions, locks, Landlock or AppContainer) remains rejected.

### 9.1 Trust boundaries and non-claims

- The live workspace is an untrusted, concurrently mutable input. It is not protected from other processes by this architecture.
- Staging is untrusted. A same-user process may read, modify, replace, rename or delete staging files and directories. A private path or ordinary user-owned ACL is not a confidentiality, integrity or immutability guarantee.
- Worker output is an untrusted proposal, never executable instruction or publication authority.
- The worker has no capability to write, rename, delete or restore objects in the live workspace. No hidden extension-host writer or privileged broker may publish on its behalf.
- Landlock/AppContainer may constrain the worker and descendants as defense in depth, but do not constrain an unrelated same-user process and do not prove staging integrity.
- Publication is an explicit user/VS Code-mediated action. It is not an unattended Mqaphi filesystem transaction and must not be represented as atomic or race-safe against a same-user adversary.
- If the platform cannot securely provision even the staging execution boundary, assignment execution is disabled; do not silently fall back to the live workspace.

### 9.2 Snapshot and proposal binding

The verifier must independently construct and validate a versioned source manifest containing, at minimum: selected workspace display identity; repository identity where available (remote identities, branch and commit); root object and filesystem/device identity where available; normalized relative path set; object type; preimage content digest; policy/schema version; and capture timestamp/sequence. Missing or ambiguous identity fields are explicit failures, not guessed values.

A proposal is bounded data, not a command stream. It contains normalized relative paths, permitted create/modify/delete intent, expected preimage digest for every affected existing path, exact output bytes and digest, and a complete change-set digest. Reject absolute paths, traversal, alternate data streams, symlink/reparse/hardlink objects, duplicate or case/normalization-colliding paths, unsupported file types, arbitrary commands, hooks and undeclared side effects. The verifier parses and hashes the exact bytes independently; it does not trust worker-supplied parsed objects or digest claims.

The approval record binds the source snapshot identifier and complete change-set digest. Immediately before presenting/applying the proposal, independently re-read the live workspace identity and affected preimages. Any root/repository replacement, missing object, digest mismatch, ambiguity, or concurrent edit rejects the entire change-set. No partial application, automatic rebase or silent conflict resolution is permitted. Approval is fresh and specific to the exact digest; any byte or path change invalidates it.

Because the live workspace remains user-controlled, if the application cannot guarantee that the displayed/approved bytes are the exact bytes the user-mediated operation consumes, Mqaphi must export/present the proposal only and leave application to an independently controlled user workflow. It must never claim secure conditional publication where no native proof exists.

### 9.3 IPC, credentials, caches and egress

All worker-to-verifier messages are untrusted. Enforce strict versioned schemas, bounded sizes/depth/counts, request and sequence binding, replay rejection, and authentication where the platform provides it. IPC must not expose arbitrary paths, shell commands, file handles or publication authority.

Do not pass mailbox tokens, VS Code secrets, credential-store access, SSH agent sockets, browser profiles or unrelated environment secrets to the worker. Git/npm remote access is disabled by default. Caches and temporary data are untrusted, scoped to the assignment, and must not be treated as a trusted source of executable content. Any required mailbox access must use a separately demonstrated allowlisted egress path; direct DNS, arbitrary TCP/UDP, redirects and child-process bypasses remain denied. A port-only Landlock rule is not a hostname allowlist.

### 9.4 Crash, recovery and audit

Record capture, verification, approval and presentation/application lifecycle events with snapshot ID, repository binding, complete proposal digest, verifier/schema version, approval identity/time and outcome. Redact credentials and sensitive absolute paths. A crash or uncertain outcome during any external/user-mediated application is **INDETERMINATE** until independently reconciled. Do not claim success, rollback or atomicity from a partial journal. Preserve the proposal and available evidence; never auto-apply on restart.

### 9.5 Normative requirement-to-test map

The following mapping is mandatory; tests must use deterministic barriers where a race is claimed and preserve sentinel bytes/hashes. These are specifications, not evidence that tests have run.

| Requirement | Required tests |
|---|---|
| Staging/source/output/manifest/proposal substitution; exact-byte independent parse and digest | XSEC-T01–T04 |
| Approval binds snapshot and complete digest; live drift, root/repository replacement reject the whole set | XSEC-T05–T07 |
| Worker cannot invoke live publication; no hidden broker/writer or live-write capability | XSEC-T08 |
| IPC spoof/replay/schema abuse; credential/cache isolation; sanitized Git environment | XSEC-T09–T11 |
| Parent relocation, target-name swap, restore/backup substitution and exact-object cleanup; these remain independent #169 native obligations | XSEC-T12–T15 |
| Runtime Landlock ABI/rights probe, descendant inheritance, unsupported kernel/filesystem fail-closed | XSEC-T16–T18 |
| Windows effective AppContainer token/descendant inheritance, reparse/share-mode/filesystem and unsupported-build fail-closed | XSEC-T19–T21 |
| IPv4/IPv6 egress bypass, DNS/UDP/redirect/rebinding, proxy outage and child/grandchild attempts | XSEC-T22–T24 |
| Crash at capture/verify/approval/apply boundaries, INDETERMINATE recovery, audit redaction and sentinel preservation | XSEC-T25–T27 |
| Backup-store ancestry, metadata/data exact-object pairing, incomplete-pair restart, generation consistency, cleanup and restore/rollback substitution | BAK-T01–BAK-T06 (supplemental to XSEC-T12–T15 and XSEC-T25–T27) |

No test ID is marked passed until exact source SHA, OS/build/kernel, filesystem, test command/run, result and sentinel evidence are attached. #169's three proof obligations—parent ancestry continuity through commit, target-name conditional identity at commit, and exact-object cleanup—remain independent and are not waived by Option B.

### 9.6 Review limitation and release status

Lead Engineer / Boardroom is the designated architecture and contract reviewer. This is a single-reviewer review; no independent Windows/Linux platform reviewer has been appointed. Record that limitation in every acceptance decision. The documents remain proposed and #189 remains OPEN / NOT ACCEPTED until the review and required evidence are complete. No mutation-capable prototype, live-workspace write, merge, release or Arvelo execution is authorized.
