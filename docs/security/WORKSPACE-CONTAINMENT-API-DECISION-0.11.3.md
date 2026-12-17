# Mqaphi 0.11.3 — Workspace Containment API Decision Record

**Status:** Evidence-based design decision; implementation NOT approved  
**Parent blocker:** #169  
**Architecture workstream:** #189  
**Branch:** `qualification/mqaphi-0.11.3-testing-toolchain`  
**Release disposition:** HOLD

## 1. Decision summary

1. **Linux path resolution:** Use a retained workspace directory FD and `openat2(2)` for every untrusted relative path. Required resolution flags: `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS`; consider `RESOLVE_NO_XDEV` only if rejecting mount/bind-mount traversal is an explicit product constraint. `openat2` first appeared in Linux 5.6. Missing syscall/flags must fail closed.
2. **Linux process confinement:** A native single-threaded launcher must establish Landlock before executing Node. The sandbox is defense in depth, not the atomic mutation primitive. Query Landlock ABI at runtime; require all rights needed by the actual policy. Do not infer support from kernel version alone. Landlock restrictions are inherited by descendants. Network controls are port-based, not domain allowlists.
3. **Windows path resolution:** `CreateFile3` plus `FILE_FLAG_DISALLOW_PATH_REDIRECTS` can reject reparse/symlink redirection in a path-based open, but it does not take a retained parent-directory handle as a root for relative create/open. It therefore does not by itself implement the required directory-handle-relative create boundary.
4. **Windows rename:** `SetFileInformationByHandle(FileRenameInfo)` with `FILE_RENAME_INFO.RootDirectory` supports a relative destination name resolved against a directory handle. This is a useful part of the replace primitive, but does not prove the complete create/open/verify/replace transaction.
5. **Windows create/open:** Microsoft documents the user-mode `NtCreateFile` API in `winternl.h`. Its `OBJECT_ATTRIBUTES.RootDirectory` member accepts a directory handle and makes `ObjectName` relative to that directory; `FILE_CREATE` provides create-only semantics and `FILE_OPEN_REPARSE_POINT` suppresses normal reparse processing for the opened component. This is the primary Windows prototype candidate. It is not accepted until component-by-component traversal, reparse rejection, share-mode locking, OS/filesystem compatibility and error semantics are independently tested.
6. **Fail-closed rule:** Until a Windows primitive proves the full contract, disable workspace mutation on Windows. Do not substitute `realpath`/pathname rechecks, `CreateFile3` alone, or AppContainer alone.

## 2. Linux decision details

### 2.1 Secure path resolution

`openat2(dirfd, relativePath, open_how)` resolves relative paths against `dirfd`. `RESOLVE_BENEATH` prevents resolution escaping the supplied directory; `RESOLVE_NO_SYMLINKS` rejects symlinks throughout the path and implies `RESOLVE_NO_MAGICLINKS`. Set flags explicitly rather than relying on the current implication of `RESOLVE_BENEATH`.

- Minimum syscall availability: Linux 5.6.
- Required operation pattern: retain the root directory FD; resolve each parent relative to that FD; retain the resulting parent FD; use basename-only descriptor-relative operations.
- Exclusive create: `openat2(parentFd, basename, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, ...)` with the required resolution flags.
- Read/replace preconditions: open target relative to retained parent FD with no-follow semantics; verify file type, device/inode identity, link count and expected content metadata through the opened FD.
- Rename/unlink: use descriptor-relative operations against retained parent FDs; do not reconstruct absolute pathnames for mutation or cleanup.
- `EAGAIN` from a resolution race may be retried only with a bounded retry policy that repeats the complete secure resolution. Exhaustion fails closed.

### 2.2 Important unresolved target-name race

A retained directory FD prevents a parent pathname replacement from redirecting operations to a different directory object. It does **not by itself** provide compare-and-swap semantics for replacing a target name if another process can concurrently replace that entry in the same directory after the target FD was checked.

Therefore `openat2` plus `renameat2` must not be described as a complete conditional replace until a deterministic target-swap test proves the actual design. Evaluate whether the supported threat model requires exclusive namespace ownership, an isolated staging/workspace model, or another kernel-enforced serialization boundary. Advisory locks are insufficient against non-cooperating processes. If no enforceable mechanism exists for the stated threat model, the operation must fail closed or the threat model must be explicitly narrowed and approved.

### 2.3 Landlock is separate

- Detect support using `landlock_create_ruleset(NULL, 0, LANDLOCK_CREATE_RULESET_VERSION)`; handle `ENOSYS` and `EOPNOTSUPP` as unsupported.
- Build `handled_access_fs` from the actual rights required by the implementation. Relevant ABI additions include `REFER` (ABI 2), `TRUNCATE` (ABI 3), TCP network restrictions (ABI 4), and thread-synchronized enforcement (ABI 8).
- A launcher that enforces Landlock before creating any threads can avoid the pre-existing-sibling-thread problem; this must be proven in the launcher architecture. Descendant threads/processes inherit the enforced domain.
- Landlock network controls constrain ports, not destination domains. A GitHub-only domain policy requires a separate enforceable egress control or proxy; port 443 alone is not GitHub-only.
- Open file descriptors acquired before sandboxing are not constrained by path rules. The launcher must avoid inheriting ambient handles that would bypass the intended boundary.


## 2.4 Linux create-versus-replace semantics — documented boundary

The Linux `rename(2)` documentation distinguishes two relevant guarantees:

- `renameat2(..., RENAME_NOREPLACE)` fails when the destination name already exists. This is a no-replace condition and is a viable candidate for publishing a newly created object, subject to filesystem support and the retained-parent-FD design.
- `renameat2(..., RENAME_EXCHANGE)` atomically exchanges the two names that exist when the syscall executes. It does not compare the destination's current inode/object identity with an identity observed earlier by the caller.
- Ordinary rename atomically replaces an existing destination name, but likewise does not provide an expected-target-identity compare-and-swap parameter.

Consequently, these documented rename modes do not by themselves implement the conditional-replace contract in section 3.2.1 of the common contract. A competing process can change which object occupies the destination name before the syscall. The syscall then acts atomically on the names as they exist at commit time, not conditionally on the earlier observed object identity.

**Current Linux disposition:** exclusive create may be prototyped using a retained parent FD and an atomic no-replace primitive after filesystem capability checks. Replace and restore remain fail-closed until a separate enforceable namespace-exclusion or conditional-commit design is demonstrated. Do not infer replace safety from `RENAME_EXCHANGE`, `RENAME_NOREPLACE`, or post-operation identity checks.

Primary reference: Linux `rename(2)` / `renameat2(2)`: https://man7.org/linux/man-pages/man2/rename.2.html



## 2.5 Linux kernel and Landlock compatibility floor — provisional

The relevant upstream mainline introduction points are:

| Capability | Upstream baseline | Security relevance |
|---|---:|---|
| `openat2(2)` | Linux 5.6 | Required candidate for constrained relative path resolution. |
| Landlock initial filesystem ABI (ABI 1) | Linux 5.13 | Initial filesystem access rights; not sufficient for the full proposed policy by itself. |
| `LANDLOCK_ACCESS_FS_REFER` (ABI 2) | Linux 5.19 | Controls cross-directory link/rename operations. |
| `LANDLOCK_ACCESS_FS_TRUNCATE` (ABI 3) | Linux 6.2 | Allows truncation to be handled explicitly; before ABI 3, truncation cannot be denied by Landlock. |
| TCP bind/connect restrictions (ABI 4) | Linux 6.7 | Allows port-based TCP restrictions; does not provide hostname/domain allowlisting. |
| UDP bind/connect-send restrictions (ABI 10) | Linux 7.2 mainline | Controls UDP local-port binding and remote-port connect/send; it is port-based, not hostname/domain filtering. Runtime ABI query remains mandatory. |

These mainline versions are orientation only. At startup the launcher must query the actual Landlock ABI using `landlock_create_ruleset(..., LANDLOCK_CREATE_RULESET_VERSION)`; a kernel version string is not an adequate capability test because distribution kernels may backport features or differ in configuration. Landlock must also be enabled in the running kernel configuration.

**Provisional floor:** if the selected filesystem policy requires both cross-directory rename/link controls and explicit truncation denial, require Landlock ABI >= 3 (mainline Linux 6.2) in addition to `openat2`. If the chosen network policy requires Landlock TCP port restrictions, require ABI >= 4 (mainline Linux 6.7) as well. Do not treat ABI 4 as GitHub-only egress: Landlock TCP rules are port-based, not destination-domain rules. A separate enforceable egress policy/proxy is required to restrict the agent to GitHub endpoints. If DNS is to be restricted at the UDP layer, ABI 10 rights (mainline Linux 7.2) and the ephemeral UDP bind behaviour must be qualified; otherwise use a separately constrained resolver/proxy policy. The Landlock ABI 10 UDP rights were merged into the Linux 7.2 development cycle; query the runtime ABI rather than inferring support from the kernel release string.

This is a provisional capability floor, not a release support declaration. #189 must freeze the actual required rights and network design before #171 may declare a supported Linux matrix. Unsupported ABI/configuration must fail closed; no best-effort reduction of handled rights is acceptable if it removes a required security control.

Primary references:
- Linux Landlock kernel documentation: https://docs.kernel.org/userspace-api/landlock.html
- Linux man-pages Landlock ABI/kernel mapping: https://www.kernel.org/pub/linux/docs/man-pages/book/man-pages-6.16.pdf#page=3580
- `openat2(2)`: https://man7.org/linux/man-pages/man2/openat2.2.html
- Linux 7.2-rc1 Landlock merge (UDP access controls): https://kernel.googlesource.com/pub/scm/linux/kernel/git/torvalds/linux/%2B/5e2e14749c3d969e263a879db104db6e9f0eb484
- Current Landlock ABI documentation (UDP network controls since ABI 10): https://docs.kernel.org/userspace-api/landlock.html


## 3. Windows decision details

### 3.1 Create/open

Microsoft documents the user-mode `NtCreateFile` API in `winternl.h`. Its `OBJECT_ATTRIBUTES.RootDirectory` accepts a directory handle obtained from a preceding `NtCreateFile`; when non-NULL, `ObjectName` is resolved relative to that directory. `FILE_CREATE` fails if the name already exists, while `FILE_OPEN_REPARSE_POINT` bypasses normal reparse processing for the component being opened. This gives Windows a documented handle-relative create/open candidate rather than requiring an unsupported path-only fallback.

The prototype must walk one path component at a time using retained directory handles, reject reparse points at every component, and verify object type/volume/file identity after each open. Test exclusive create and open-existing semantics on supported file systems. Evaluate whether opening the parent and target handles with carefully selected share modes can prevent concurrent rename/delete during the transaction; if an incompatible pre-existing handle exists, fail closed rather than retrying with weaker sharing.

`CreateFile3` separately rejects path redirection when `FILE_FLAG_DISALLOW_PATH_REDIRECTS` is set, but it still receives an `lpFileName` path and has no parent-handle `RootDirectory` parameter. Its current Microsoft Requirements table lists Windows 11 24H2 / Windows Server 2025, while its remarks mention Windows 8 / Server 2012 support for some technologies and `_WIN32_WINNT >= 0x0602`; treat this documentation discrepancy as unresolved and do not make CreateFile3 the baseline dependency.

`FILE_OPEN_REPARSE_POINT` applies to the component being opened, not a blanket proof for an unchecked multi-component path. Component-by-component handle verification remains mandatory.

### 3.2 Rename

Microsoft documents `FILE_RENAME_INFO.RootDirectory` as a directory handle used when `FileName` is relative. `SetFileInformationByHandle` can therefore anchor the rename destination to a retained directory object. The prototype must still test target replacement, destination reparse points, cross-volume behaviour, sharing violations, file-system differences and exact replace semantics.


### 3.2.1 Windows create-versus-replace semantics — documented boundary

The user-mode `NtCreateFile` documentation establishes the following:

- `OBJECT_ATTRIBUTES.RootDirectory` can anchor a relative name to a directory handle.
- `FILE_CREATE` fails if the name already exists and creates it only when absent. This is the documented no-replace create candidate.
- `FILE_SUPERSEDE`, `FILE_OVERWRITE` and their `*_IF` variants perform replacement/overwrite semantics, but the documented call does not accept an expected target file ID to compare atomically at commit.
- `ShareAccess` controls which access modes other opens may request while a handle remains open. An exclusive share mode can cause conflicting opens to fail, and an existing incompatible handle can cause the attempted exclusive open to fail.

The documented `FILE_RENAME_INFORMATION` structure similarly provides a relative destination directory handle and a `ReplaceIfExists` boolean. The documentation does not describe an expected destination file ID parameter or a conditional replacement based on the identity previously verified by the caller.

**Current Windows disposition:** `FILE_CREATE` is a candidate for exclusive create, subject to component-by-component traversal, reparse-point rejection, filesystem qualification and parent-handle identity tests. The documented APIs do not, by themselves, prove conditional replacement of a previously verified target. Share-mode exclusion is a prototype candidate only: demonstrate how the agent can hold the necessary exclusion while performing its own replacement, how pre-existing handles are handled, and whether every supported filesystem prevents competing rename/delete operations for the entire transaction. If this cannot be proven, replace and restore remain fail-closed.

Primary references:
- User-mode `NtCreateFile`: https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile
- `FILE_RENAME_INFORMATION`: https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information



### 3.2.2 Parent-directory ancestry continuity

The handle-relative APIs described above bind operations to a directory object, but a retained handle does not itself prove that the directory object remains a descendant of the selected workspace root until the mutation commits.

- **Linux:** an `openat2` lookup with `RESOLVE_BENEATH` constrains resolution while the lookup occurs. Once a child directory FD has been obtained, a competing process with sufficient namespace permissions may attempt to rename that directory elsewhere before a later `openat`, `renameat2` or `unlinkat` operation uses the FD. The FD still identifies the same directory object; the lookup flag is not a documented reservation of its future ancestry. Landlock constrains the agent's own actions and descendants; it does not automatically constrain an unrelated competing process performing the rename.
- **Windows:** `NtCreateFile` with `OBJECT_ATTRIBUTES.RootDirectory` and a retained directory HANDLE bind the relative open to that directory object. The handle does not, by itself, reserve the directory's position beneath the selected workspace root. AppContainer constrains the agent token and descendants; it does not automatically prevent a separate process with sufficient ACL rights from relocating the directory object.

**Required prototype result:** after resolving and retaining a child parent directory, a competing process must attempt to rename it outside the workspace root and replace the original path before the agent's mutation syscall. The operation must reject without mutating the relocated directory. The test must cover create, replace, restore and cleanup, with outside sentinels and exact object-identity evidence.

A pre-operation ancestry walk or pathname recheck is not sufficient because it recreates the same check/use race. The implementation must prove an OS-enforced namespace exclusion mechanism or another native primitive that preserves ancestry for the full operation. If no such mechanism is available for a supported platform/filesystem, mutations through that directory remain fail-closed.

This ancestry-continuity requirement is independent of the target-name conditional-replace problem in section 3.2.1. Both must be solved; solving only one does not close #169.


### 3.2.3 Candidate: OS-enforced namespace ownership lease (unaccepted)

A protected namespace lease is a candidate design to evaluate alongside platform-specific conditional-commit primitives. The hypothesis is that the agent can obtain exclusive authority over the relevant directory namespace for the complete verify-to-commit interval, rather than relying on cooperative locks. This section records a research direction only; it is not an accepted security boundary.

**Linux candidate — dedicated execution identity and protected ancestor chain**

Linux `rename(2)` checks write permission on the containing directories and search permission along path prefixes. A dedicated Mqaphi execution UID, combined with a protected ancestor chain that denies untrusted principals the directory permissions needed to rename or replace entries, may exclude a competing namespace writer. The protected chain must include the directory containing the selected workspace root; protecting only the workspace root does not prevent an attacker from relocating that root through its parent. A workspace beneath an ancestor writable by the interactive user is not protected against that user. Sharing the agent's UID with untrusted interactive processes invalidates this model.

The prototype must demonstrate effective ownership, mode bits, POSIX ACLs, ancestor permissions and privilege boundaries at lease acquisition and commit. It must test a second UID attempting parent relocation, target substitution and cleanup interference. It must fail closed if the required protected chain cannot be established. A private agent-owned staging root may be necessary, which changes the product model: VS Code/user writes must be paused, mediated, or performed against a separate copy with controlled import/export. A UI mutex alone is not enforcement.

**Windows candidate — protected DACLs and retained no-delete-share handles**

Microsoft documents that `FILE_SHARE_DELETE` controls whether later opens may request delete access, and that delete access permits both rename and delete. Share modes remain effective until the handle is closed. A prototype should attempt to retain handles for the relevant ancestor chain, parent directory and target without `FILE_SHARE_DELETE`; if an incompatible pre-existing handle prevents acquisition, reject the lease. Do not retry with weaker share flags.

The user-mode Microsoft `NtCreateFile` reference documents a non-NULL `OBJECT_ATTRIBUTES.RootDirectory` as a directory handle obtained by a preceding `NtCreateFile` call, with `ObjectName` interpreted relative to that directory. It documents `FILE_CREATE` as a create disposition. However, that user-mode reference does not establish a minimum supported client build or a complete filesystem matrix. Do not infer those from the separate kernel-driver `ntifs.h` DDI page, whose Windows 2000 minimum applies to the driver API surface, not automatically to this user-mode design. The published user-mode contract also does not establish the exact combination of `OBJ_DONT_REPARSE` and a filesystem `RootDirectory` handle as a version-stable security guarantee; do not depend on that combination. If the prototype uses `FILE_OPEN_REPARSE_POINT` component-by-component instead, qualify that documented path separately and reject every reparse-point component before proceeding.

References: https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile and https://learn.microsoft.com/en-us/answers/questions/6056645/does-user-mode-ntcreatefile-support-obj-dont-repar.

Protected DACLs must also be evaluated for untrusted principals, including `DELETE`, `FILE_DELETE_CHILD`, directory create rights, `WRITE_DAC` and `WRITE_OWNER`, including inherited ACEs and ownership changes. The prototype must establish the threat boundary for administrators and privileged owners; it must not imply protection from an administrator who can alter the security descriptor or use privileged access. Test existing handles, competing opens, parent relocation, target replacement, VS Code activity and cleanup on each supported filesystem. No NTFS/ReFS/network/removable-filesystem equivalence is assumed.

**Common acceptance conditions**

- The lease is established by OS access control and/or kernel-enforced handle/share semantics, not advisory locks, in-process mutexes or UI state.
- Every directory from a stable protected ancestor through the workspace root and operation parent is covered.
- Every pre-existing incompatible handle or untrusted principal with an effective namespace-changing path causes lease acquisition to fail closed.
- Deterministic tests pause after parent/target verification, attempt parent relocation and target-name replacement from another process, then resume the operation. No relocated directory, competing object or outside sentinel may be changed.
- The tests cover create, replace, restore and cleanup separately, and include crash/restart lease teardown.
- User/VS Code editability, Git/npm cache and temp paths, mailbox access and crash recovery are explicitly designed; no workspace ACL/mode changes are made without a separately reviewed product flow.

Primary references:
- Linux `rename(2)` permissions and rename semantics: https://man7.org/linux/man-pages/man2/rename.2.html
- Windows file sharing modes and delete/rename access: https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilea
- Windows file/directory rights, including `FILE_DELETE_CHILD`, `WRITE_DAC` and `WRITE_OWNER`: https://learn.microsoft.com/en-us/windows/win32/fileio/file-access-rights-constants

**Disposition:** candidate for #171/#172 research after #189's contract gate; not a platform guarantee. Until the complete lease is independently proven, parent ancestry continuity and target-name conditional identity remain unresolved and mutation remains fail-closed.

### 3.3 Process containment

AppContainer is a process security boundary and must be qualified separately from the file operation primitive. Verify the effective token, package SID ACLs, capabilities, network restrictions, inherited child-process context and cleanup/rollback. AppContainer does not automatically prove that a pathname-based mutation is atomic relative to a concurrently modified directory namespace.

### 3.3.1 Mailbox network egress — observed endpoint inventory and policy

**Source inspection:** `packages/mailbox-agent/src/agent.ts` on this qualification branch constructs its production API origin as `https://api.github.com`. Its direct mailbox HTTP operations are:
- `GET /repos/{owner}/{repo}/issues?state=open&labels=bridge-task&per_page=100&page={n}` (poll open task issues);
- `GET /repos/{owner}/{repo}/issues/{issue_number}` (refresh issue state);
- `GET /repos/{owner}/{repo}/issues/{issue_number}/comments` and paginated comment reads (load mailbox/state);
- `POST /repos/{owner}/{repo}/issues/{issue_number}/comments` (publish result/state comments);
- `POST /repos/{owner}/{repo}/labels` and `PATCH /repos/{owner}/{repo}/issues/{issue_number}` (label reconciliation).

The inspected agent uses Node `fetch(API + route)`; the API origin is fixed to `https://api.github.com` outside the explicitly test-only localhost override. The inspected Git invocation is for local repository operations. The `npm` invocations are associated with workspace install operations, which remain production-blocked by the fail-closed gate. This inventory is scoped to the inspected mailbox-agent code; it is not a claim that all future Git/npm, VSIX, update, or extension workflows need no other network endpoints.

**Current least-privilege policy candidate:** permit the mailbox process to reach only `api.github.com:443` through an enforceable egress broker/proxy. Deny direct outbound connections from the sandbox to all other destinations, including arbitrary TCP/UDP and direct DNS. The broker must resolve the approved hostname itself, validate TLS certificates and the HTTP Host/SNI authority, reject IP-literal/alternate-host requests, and re-check every redirect destination before following it. Do not assume that a port-443 Landlock rule, AppContainer `internetClient` capability, environment proxy variable, or application-level hostname check alone enforces a destination allowlist.

**DNS:** prefer proxy-side resolution so the sandbox does not require direct DNS. If direct DNS is unavoidable, specify the resolver IP, transport, port, allowed query policy, rebinding behaviour, and whether TCP fallback is allowed; test that no other UDP/TCP destinations can be reached. Landlock ABI 10 UDP port rules do not provide hostname filtering. A wildcard DNS allowance is not equivalent to GitHub-only egress.

**Descendant policy:** mailbox descendants inherit the same deny-by-default network boundary. Git/npm network access is not included in the mailbox allowlist. If a later approved assignment requires remote Git or package registry access, it must use a separate, explicit capability and a separately reviewed destination policy (including redirects, registry scopes, package tarball/CDN hosts, Git remote hosts, and credential forwarding). Do not widen the mailbox proxy allowlist globally to accommodate a child process.

**Acceptance tests:** capture attempted destinations at the OS/proxy boundary; verify approved API calls succeed; verify direct connections to arbitrary HTTPS, DNS, loopback services, link-local/metadata addresses, private networks and alternate GitHub-related hosts fail; test redirects to unapproved hosts, DNS rebinding, IPv4/IPv6, proxy bypass variables, child/grandchild processes and proxy outage. Proxy outage or policy ambiguity must fail closed. Record the exact permitted hostname, port, process identity and policy revision in the sandbox evidence.

This is a contract proposal based on the currently inspected source routes. It does not yet prove that a particular Linux or Windows egress broker is correctly enforced, and it does not authorize mutation-capable implementation.

### 3.4 Current decision

Windows has a documented handle-relative create/open candidate (`NtCreateFile`) and a documented handle-relative rename destination (`FILE_RENAME_INFO.RootDirectory`). The complete operation set is still not accepted: component traversal, reparse behavior, share-mode exclusion, target identity and file-system differences require a native prototype. If the create/open path cannot meet the common boundary, Windows workspace mutation remains disabled.

## 4. Cross-platform operation matrix

**Interpretation:** “Candidate” means a documented primitive suitable for an isolated prototype, not an accepted security guarantee. No mutation operation is approved until both parent-ancestry continuity (section 3.2.2) and the operation-specific namespace condition (section 3.2.1) are demonstrated on the supported OS/filesystem combination. If either invariant is not proven, the operation remains fail-closed.

| Operation | Linux candidate | Windows candidate | Acceptance evidence / current disposition |
|---|---|---|---|
| Root binding | Retained root directory FD + `fstat` identity | Retained directory HANDLE + volume/file identity | Root replacement/relocation during operation; identity must remain bound. |
| List/search | FD-relative component traversal using `openat2` with explicit beneath/no-symlink/no-magic-link resolution | Component-by-component `NtCreateFile` opens relative to retained directory HANDLEs; reject reparse points at every component | Symlink/reparse, magic-link, junction, hardlink and parent substitution tests. Read-only prototype only until traversal policy is accepted. |
| Read | `openat2` relative to retained parent FD + opened-FD type/identity verification | `NtCreateFile` with `OBJECT_ATTRIBUTES.RootDirectory` + opened-HANDLE type/volume/file identity verification; `FILE_OPEN_REPARSE_POINT` handled per component | Parent/target substitution tests and identity verification. `CreateFile3` is not the handle-relative primitive; it has no `RootDirectory` parameter. |
| Exclusive create | `openat2`/descriptor-relative create with `O_CREAT | O_EXCL | O_NOFOLLOW` under retained parent FD | `NtCreateFile` with `OBJECT_ATTRIBUTES.RootDirectory` and `FILE_CREATE`; documented create-only semantics | Deterministic competing-create and parent-relocation tests; filesystem qualification. Candidate only. Parent ancestry continuity remains unproven, so production create remains fail-closed. |
| Replace/write | Retained parent FD + operation-owned temporary object + descriptor-relative rename candidate; no documented expected-target-identity compare in the cited rename modes | Retained parent HANDLE + operation-owned temporary object + handle-relative `FILE_RENAME_INFO.RootDirectory` candidate; documented API has no expected-target-file-ID compare | Pause after target precondition verification, swap destination entry, then resume. Reject without changing competitor. Both platforms remain fail-closed absent conditional commit or enforceable exclusive namespace ownership; ancestry continuity must also pass. |
| Restore | Same conditional-replace requirements, with verified backup object identity and destination preconditions | Same conditional-replace requirements, with verified backup object identity and destination preconditions | Race backup and destination substitution independently; preserve sentinels. Fail-closed until both invariants pass. |
| Cleanup | Descriptor-relative unlink of the exact operation-owned temporary object | Handle-relative disposition/delete of the exact operation-owned temporary object | Relocate parent after handle acquisition and substitute the original path; cleanup must not touch relocated/outside objects or attacker replacements. Fail-closed if ancestry continuity is not enforced. |
| Descendants | Landlock established before Node exec; exact handled rights and runtime ABI must be queried | AppContainer established before Node exec; effective token, capabilities, ACLs and network policy must be verified | Child/grandchild inheritance and escape tests. Process confinement is separate from filesystem transaction safety. |

### Matrix gaps that remain contract decisions

- Freeze the Linux supported kernel/distribution/filesystem matrix and exact Landlock handled rights; runtime ABI query is mandatory. The mailbox source inventory and api.github.com:443 proxy policy are now specified in section 3.3.1, but Linux OS-level no-bypass enforcement and proxy implementation remain unproven. Direct DNS should be denied; if the final design requires direct DNS, its resolver and UDP/TCP policy must be explicitly qualified.
- Freeze the Windows minimum supported build, supported filesystem list, effective AppContainer policy, Windows Filtering Platform or equivalent no-bypass egress enforcement, and the complete handle/share-mode transaction. No Windows minimum build is currently approved.
- Neither platform has yet demonstrated parent-ancestry continuity against a competing process with sufficient namespace/ACL rights.
- Neither platform has yet demonstrated target-name conditional identity for replace/restore.
- Until these gaps are resolved and independently reviewed, the matrix is a research/prototype map, not a support declaration or mutation enablement decision.

## 5. Required prototypes and tests

### Linux
- Native launcher opens and retains the selected root FD.
- Verify `openat2` flags and runtime support; reject older kernels or unsupported filesystems as configured.
- Implement create, read, replace, restore and cleanup using retained directory FDs.
- Add a deterministic hook after target verification and before replacement; race a competing target swap at that exact boundary.
- Test parent rename/replacement, symlink and magic-link traversal, bind mount policy, hardlink aliases, target swap, child process and restart/rebind.
- Test Landlock ABI detection and descendant inheritance before any Node thread is created.

### Windows
- Native launcher opens the selected directory and records volume/file identity.
- Prototype relative create/open separately from relative rename. Do not treat `CreateFile3` reparse rejection as proof of handle-relative create.
- Verify `FILE_RENAME_INFO.RootDirectory` semantics on supported local filesystems and reject unsupported cases.
- Test parent replacement, junction/reparse substitution at every component, target swap, hardlinks, alternate data streams, case/normalization aliases, sharing violations, restore and cleanup.
- Verify AppContainer effective token, exact ACL grants, network policy, child/grandchild inheritance and teardown.

### Both
- Outside-workspace sentinels must remain byte-for-byte unchanged.
- No mutation may be reported successful if the object identity or namespace binding is uncertain.
- Run deterministic cases and repeated stress on Windows and Ubuntu.
- Build and test the exact VSIX, then verify the installed runtime enforces the same boundary.

## 6. Contract acceptance checklist

The contract is **NOT ACCEPTED** until every item below has an explicit decision, supporting API evidence, and independent review. “Prototype candidate” is not a pass.

- [ ] Threat model freezes adversaries and privilege assumptions, including same-user processes, administrators/root, pre-existing handles, VS Code and child/grandchild processes.
- [ ] Workspace identity and assignment/checkpoint binding are normative, including root identity, volume/device identity, filesystem identity and re-open/restart behaviour.
- [ ] Linux support matrix freezes minimum kernel/API capabilities, Landlock handled rights, openat2 requirements, filesystem exclusions and unsupported-kernel fail-closed behaviour.
- [ ] Windows support matrix freezes minimum client build, supported filesystems, documented user-mode API/flag combinations, reparse-point policy and unsupported-case behaviour.
- [ ] Parent-ancestry continuity is enforced for the entire transaction, including parent relocation after handle acquisition.
- [ ] Exclusive create is separately proven with atomic no-replace semantics and parent-ancestry continuity.
- [ ] Replace/restore have a proven target-name conditional commit or a reviewed OS-enforced exclusive-namespace lease; a post-commit identity check is not accepted as a substitute.
- [ ] Cleanup is restricted to the exact operation-owned temporary object and cannot fall back to a pathname.
- [ ] Descendant confinement is established before Node starts and proven for child/grandchild processes, with no unsandboxed fallback.
- [ ] Mailbox egress is deny-by-default, limited to the reviewed GitHub API route set through an enforceable broker/proxy, and cannot be bypassed by direct sockets, DNS, redirects, environment variables or descendants.
- [ ] Deterministic synchronization hooks and adversarial tests cover parent relocation, target substitution, competing create, reparse/symlink/hardlink, restore, cleanup, crash/restart, network bypass and outside sentinels.
- [ ] Exact packaged VSIX payload and installed-runtime qualification are tied to the exact accepted source head.
- [ ] The final operation matrix, unsupported combinations, failure semantics and audit evidence are independently reviewed and accepted.

Any unchecked item blocks acceptance of #189. #171/#172 may continue API research and non-mutating prototype preparation only; mutation-capable implementation and qualification remain blocked. #169 remains HIGH / RELEASE BLOCKER.
## 6. Explicit non-claims

This record does not close #169, approve #171/#172, establish a native implementation, or enable workspace mutation. Linux and Windows candidates remain subject to prototype evidence. The target-name compare-and-swap problem is an explicit unresolved design question, not an assumed property of directory handles.

## 8. Primary references

- Linux `openat2(2)`: https://man7.org/linux/man-pages/man2/openat2.2.html
- Linux Landlock userspace API: https://docs.kernel.org/userspace-api/landlock.html
- Microsoft user-mode `NtCreateFile`: https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile
- Microsoft `CreateFile3`: https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfile3
- Microsoft `FILE_RENAME_INFO`: https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_rename_info
- Microsoft `SetFileInformationByHandle`: https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle


## 7. Same-user competing-process assessment — required architecture consequence (16 December 2026)

The Product Owner has confirmed that the adversary includes a non-cooperating process running under the same logged-in OS account as Mqaphi. This is stronger than testing a second unprivileged UID/SID and changes how the proposed namespace-lease candidates must be evaluated.

### Linux protected-ancestor candidate

The current proposal to protect the ancestor chain with ownership, mode bits and POSIX ACLs is not sufficient merely because the agent uses a dedicated UID. It must prove that the interactive same-user process cannot change the effective permissions, obtain equivalent namespace authority, or interfere through a privileged helper. If the agent and interactive process share a UID, the existing proposal itself records that the model is invalid; no second-UID-only test may be presented as satisfying the product threat model.

The prototype/design must either prove a genuinely separate protected execution identity or use the Product Owner-selected untrusted local staging workflow with independently verified, human-mediated proposal publication. Untrusted staging is not a protected namespace and provides no integrity, confidentiality or availability guarantee against a same-user process. Its purpose is to remove direct live-workspace mutation authority from the worker, not to solve same-user namespace exclusion within staging. Specify snapshot/proposal verification, concurrent-edit conflict rejection, credential/cache isolation and crash recovery. Landlock applied to the agent and descendants does not confine an unrelated same-user process.

### Windows DACL/share-mode candidate

The DACL and retained no-delete-share handle proposal is not accepted based on ACL presence or a different low-privilege test. Evidence must show that a competing process with the same logged-in user token cannot rewrite the relevant DACL/ownership or exercise another namespace-changing path, and that the retained handle/share-mode design blocks every relevant rename/delete path on each supported filesystem. The prototype must record effective token SIDs, ownership, granted rights, inherited ACEs, handle access/share flags and filesystem identity. If the interactive user can alter the protection or an incompatible handle prevents safe acquisition, reject the lease; never retry with weaker sharing.

AppContainer confines the agent and descendants, not an unrelated process outside the container. It is a separate control and cannot be counted as same-user namespace exclusion.

### Required architecture decision and test change

Before #189 can be accepted, the selected Option B workflow must be fully specified as untrusted staging plus independently verified, human-mediated publication. This is not an OS-enforced staging-integrity boundary and does not claim same-user resistance for staging. A separately protected execution identity or another OS primitive would be a different architecture and requires a new explicit Product Owner decision; neither is approved by the current decision.

Do not claim the first option solely from a different UID/SID or AppContainer SID. Demonstrate the effective authority of the same-user adversary against the actual protected objects. Deterministic parent-relocation, target-swap, temporary-object and cleanup tests must use a separate process with the same logged-in user identity and synchronize at the exact native pre-commit boundary. A second-identity test remains useful supplemental evidence only.

The administrator/root/kernel boundary remains separate and must be explicit. If no viable same-user boundary is demonstrated, all affected mutation operations remain disabled. This assessment does not authorize mutation-capable implementation, release or Arvelo execution.



## 8. Historical architecture options — SUPERSEDED by Product Owner decision in §9 (17 December 2026)

This section records historical analysis only. It is not normative architecture direction. In particular, its former description of “protected staging” and any claim that staging removes same-user interference are withdrawn. The selected model is untrusted staging; it does not protect staging against same-user processes.

### Option A — privileged broker with protected execution identity

A small, separately installed OS service owns the protected execution identity, staging root and policy. The VS Code extension submits bounded, schema-validated assignments over a narrow authenticated IPC protocol. The broker validates workspace identity and assignment authority independently; it does not trust caller-supplied paths or accept arbitrary commands. The worker and all descendants run under a restricted identity and inherit process/network confinement.

**Advantages:** the interactive user's ordinary process token cannot directly modify service-owned staging objects; the security boundary is enforceable outside the user's normal process identity; unattended bounded execution remains possible inside staging.

**Costs and risks:** installation, service lifecycle, privilege management, IPC authentication/authorization, upgrade/rollback, crash recovery and cross-platform parity become product responsibilities. A privileged broker is a high-value attack surface and requires a very small API, strict input validation, no arbitrary path/command primitive, auditable policy and independent security review. Service identity alone does not solve publication into a user-writable workspace.

### Option B — untrusted local staging with mediated publication (historical label corrected)

The agent works only in explicitly untrusted local staging. The live workspace is treated as an input snapshot. Another process under the same user may read, alter, replace, rename or delete staging content at any time. The agent and verifier make no staging confidentiality, integrity, availability or isolation claim against that adversary. Results are exported as a proposal/change-set; the user or VS Code performs any live-workspace application.

**Advantages:** the worker has no live-workspace write/publication capability; therefore it cannot directly perform unattended live mutation. This does not protect staging, prevent same-user staging tampering, or prove that the live workspace is race-free during user-mediated application.

**Costs and risks:** source and output may be substituted between reads; verification is point-in-time evidence only. The verifier must independently parse/hash exact proposal bytes, bind them to the captured snapshot, recheck affected live preimages, reject the entire set on drift/conflict, and require fresh explicit approval. If exact approved bytes cannot be guaranteed as the bytes consumed, export/present only and leave application to an independently controlled user workflow. Do not claim atomicity, protected staging or a solved same-user namespace race.

**Security boundary:** the worker's lack of live-write authority is the boundary. Staging remains untrusted and human-mediated publication remains outside Mqaphi's mutation authority.

### Option C — same-user agent with permissions, locks or AppContainer/Landlock only

This option is rejected for the confirmed threat model. The competing process shares the user's authority to change user-owned namespace entries and may not cooperate with locks. Landlock/AppContainer restrict the agent's descendants, not the separate competing process. These controls may be defense in depth but cannot be the sole namespace-exclusion guarantee.

### Required comparison and provisional recommendation

The next design review must compare Option A and Option B against: same-user namespace authority; pre-existing handles; parent relocation; target-name substitution; crash/restart; VS Code concurrent edits; Git/npm caches; mailbox credentials; network egress; installation and upgrade; user consent; supportability; and failure recovery.

**Historical recommendation superseded:** the Product Owner selected the explicitly untrusted staging workflow in §9.1. Option A (privileged broker) is not approved. This decision does not certify staging as secure or protected; it only removes live-workspace mutation authority from the worker and requires independent verification plus user-mediated publication.

### Decision gates

1. Product owner accepts the execution model and its editability/consent trade-offs.
2. Security review defines trust boundaries for staging, IPC (if any), source snapshot and publication.
3. Platform designs provide concrete identity, ACL/ownership, handle and lifecycle proofs.
4. Same-user competing-process tests exercise the actual installed identity and protected objects.
5. Parent ancestry and target-name conditional identity are proven independently.
6. Only then may #189 be accepted and mutation-capable work in #171/#172 be considered.

No option in this section authorizes mutation of the live workspace. #169 remains HIGH / RELEASE BLOCKER; Mqaphi remains HOLD; Arvelo execution remains prohibited.

## 9. Product Owner execution-model decision and current platform disposition (17 December 2026)

### 9.1 Selected architecture: Option B

The Product Owner selected **untrusted local staging plus independently verified, human-mediated publication**. This supersedes the provisional recommendation in section 8. A privileged broker (Option A) is not approved. Same-user mutation relying only on permissions, locks, Landlock or AppContainer (Option C) is rejected.

The worker operates only on untrusted staging and has no live-workspace write/publication capability. Staging may be altered, replaced, renamed or deleted by another process under the same user. Treat every worker output and IPC message as hostile. No hidden extension-host writer or privileged broker may publish for the worker. Landlock/AppContainer are defense-in-depth process controls only; neither protects staging from an unrelated same-user process.

A separate verifier must parse and hash exact proposal bytes and bind them to a versioned source manifest: workspace/root identity, filesystem/device identity where available, repository remote/branch/commit identity where available, normalized relative paths, object types, preimage digests and policy/schema version. Proposals are bounded create/modify/delete data, not commands. Reject traversal, absolute paths, ADS, links/reparse objects, hardlinks, duplicate/case/normalization collisions, unsupported types, hooks and arbitrary side effects. Approval binds the source snapshot ID and complete change-set digest. Immediately before presentation/application, revalidate root/repository identity and every affected preimage. Any mismatch, drift or ambiguity rejects the entire set; no partial apply, auto-rebase or silent conflict resolution.

Publication is user/VS Code-mediated, not an unattended Mqaphi transaction. If exact approved bytes cannot be guaranteed to be the bytes consumed by the user-mediated operation, Mqaphi only presents/exports the proposal and does not apply it. Never claim atomic or race-safe live publication without separate native proof. A crash or uncertain application result is INDETERMINATE pending independent reconciliation; never auto-apply on restart.

### 9.2 Linux Landlock ABI correction and interpretation

The ABI number, not the kernel release string, is the runtime capability authority. Query landlock_create_ruleset(..., LANDLOCK_CREATE_RULESET_VERSION) and reject unsupported required rights. Upstream mainline introduction points currently documented are:

| Landlock ABI | Mainline kernel baseline | Feature relevant to policy |
|---:|---:|---|
| 1 | 5.13 | Initial filesystem access rights |
| 2 | 5.19 | LANDLOCK_ACCESS_FS_REFER |
| 3 | 6.2 | LANDLOCK_ACCESS_FS_TRUNCATE |
| 4 | 6.7 | TCP bind/connect port restrictions |
| 5 | 6.10 | Device IOCTL restriction |
| 6 | 6.12 | Abstract UNIX socket and signal scopes |
| 7 | 6.15 | Landlock audit logging controls |
| 8 | 7.0 | Thread-synchronized enforcement (LANDLOCK_RESTRICT_SELF_TSYNC) |
| 9 | 7.1 | Pathname UNIX socket resolution restriction |
| 10 | 7.2 | UDP bind/connect-send port restrictions and quiet-rule controls |

These are upstream mainline orientation points, not distro support commitments; backports and configuration vary. ABI 4/10 port restrictions are not hostname allowlists. No ABI/kernel floor is approved for Mqaphi because the exact handled rights and independent egress enforcement are not frozen. ABI 11/12 features are outside the current minimum-policy proposal and must not be assumed. A missing required right or unavailable independent network control means fail closed, not a reduced policy.

### 9.3 Windows and filesystem support status

- NtCreateFile with OBJECT_ATTRIBUTES.RootDirectory and FILE_CREATE remains a documented handle-relative exclusive-create candidate; component-by-component traversal, reparse rejection and same-user race behavior are unqualified.
- FILE_RENAME_INFO.RootDirectory supports a relative destination directory handle. ReplaceIfExists is not a comparison against an expected target file ID; it is not conditional replacement proof.
- AppContainer constrains the worker and descendants, not an unrelated same-user process. It is not a staging-integrity or publication guarantee.
- No minimum Windows build or supported filesystem is approved. Windows 10 22H2 / Windows 11 24H2 on local NTFS may be used as proposed qualification targets only. ReFS, FAT/exFAT, removable and network filesystems remain unqualified and fail closed.
- Linux Ubuntu LTS on a local filesystem may be used as a proposed qualification target only. No distribution, kernel/ABI or filesystem support declaration is approved. NFS/SMB/FUSE/overlay/bind-mount variants remain unqualified until separately tested.
- These target choices are test planning, not product support commitments. VS Code 1.95 compatibility remains mandatory; no SQLite/backend decision is made by this security record.

### 9.4 Operation-by-operation current disposition

| Operation | Linux | Windows | Gate |
|---|---|---|---|
| Workspace identity capture / read-only snapshot | Candidate only; openat2 + retained descriptors and identity verification | Candidate only; component-wise NtCreateFile + retained handles and identity verification | Reject ambiguity, links/reparse points and unsupported filesystem cases. |
| List/search/read | Read-only prototype only | Read-only prototype only | Requires component traversal, object type/identity and same-user adversarial qualification. |
| Exclusive create in live workspace | Disabled | Disabled | #169 ancestry continuity and exact-object cleanup proof remain absent; Option B worker has no live-write authority regardless. |
| Replace/write in live workspace | Disabled | Disabled | No target-name conditional commit or proven namespace exclusion; #169 blocker. |
| Restore in live workspace | Disabled | Disabled | Backup and destination identity binding plus both #169 commit obligations unproven. |
| Temporary staging writes | Untrusted staging only; no integrity/confidentiality claim against same-user process | Untrusted staging only; no integrity/confidentiality claim against same-user process | Independently verify exact bytes/digests; reject tampering. If staging boundary cannot be provisioned, disable execution. |
| Cleanup | Best effort only against verified operation-owned staging object; on uncertainty preserve and report | Same | No reconstructed-path cleanup; exact-object identity required. |
| User-mediated proposal publication | Outside Mqaphi mutation authority | Outside Mqaphi mutation authority | Fresh approval bound to snapshot + digest; whole-set drift/conflict rejection; no atomicity claim. |
| Descendant execution / egress | Landlock runtime rights plus independent no-bypass network enforcement required | AppContainer effective token plus independent no-bypass network enforcement required | No direct DNS/arbitrary TCP/UDP/redirect/child bypass; not yet proven. |



### 9.4.1 Backup-store namespace and recovery qualification

The backup store is a separate namespace from both the workspace root and the live restore destination. No API primitive listed in this record is currently accepted as proving backup-store ancestry, exact-object pair binding, generation consistency or crash-safe multi-object completion. These are independent qualification obligations, not automatic consequences of retaining a workspace directory FD/HANDLE.

The implementation-neutral contract is:

| Backup operation | Required evidence | Disposition until proven |
|---|---|---|
| Create data/metadata pair | Independently bound backup-root ancestry; exact data and metadata object identities; both tied to one store generation; durable COMPLETE classification only after full verification | Do not treat a partially created pair as a recovery point. |
| Enumerate/inspect | Enumeration and subsequent opens remain bound to the same store namespace generation and exact objects; reject entry substitution and mismatched pair members | Unverified entries may be shown only as untrusted diagnostics; never as restorable backups. |
| Crash/restart recovery | PREPARING/INCOMPLETE records are excluded from restore; ambiguous object/generation/commit state becomes INDETERMINATE and preserves evidence | No automatic promotion, restore or destructive cleanup. |
| Cleanup | Exact operation-owned objects, verified store ancestry and generation remain bound through deletion | Preserve on uncertainty; no reconstructed-path or hash-only deletion. |
| Restore/rollback | Verified source pair remains bound through consumption; destination satisfies the same ancestry-continuity and conditional-target-commit requirements as ordinary replace | Disabled until both backup-store and live-destination obligations pass. |

Use the following logical record states: `PREPARING`, `COMPLETE`, `INCOMPLETE/UNAVAILABLE` and `INDETERMINATE`. Only a durably established COMPLETE pair whose exact objects and store generation are independently reverified may be considered for restore. A journal/status field or matching digest is not object-identity proof. The design must specify durable write ordering and restart reconciliation; it must not assume a multi-file atomic transaction without platform evidence.

**Supplemental deterministic test hooks (BAK-T01..BAK-T06):**
- BAK-T01: relocate/replace backup root and ancestors between validation and create/enumerate/inspect/cleanup/restore.
- BAK-T02: substitute metadata and data entries independently between enumeration and open.
- BAK-T03: crash/fail after data creation, after metadata creation and before durable COMPLETE; restart must exclude incomplete pairs.
- BAK-T04: substitute either pair member or change store generation between verification steps; return INDETERMINATE and preserve sentinels.
- BAK-T05: crash during cleanup and restore/rollback; preserve uncertain objects and prohibit pathname fallback.
- BAK-T06: independently race source-backup substitution and destination target replacement at the native pre-commit boundary; reject the whole operation and preserve sentinels.

BAK-T01..T06 supplement, and do not replace, XSEC-T12..T15 and XSEC-T25..T27 or #169's ancestry, conditional-target and exact-object-cleanup proof obligations. No result is passed until the exact source SHA, OS/build/kernel, filesystem, command/run, outcome and sentinel evidence are recorded.

### 9.5 Required acceptance test mapping

The common contract's XSEC-T01..T27 catalogue is normative: T01–T04 staging/proposal substitution; T05–T07 snapshot/approval/drift binding; T08 worker publication denial; T09–T11 IPC/credential/cache isolation; T12–T15 #169 native ancestry/target/restore/cleanup races; T16–T18 Linux ABI/descendant/unsupported-platform behavior; T19–T21 Windows token/reparse/filesystem/unsupported-platform behavior; T22–T24 egress bypass; T25–T27 crash recovery, INDETERMINATE state and audit/sentinel integrity. Each result must include exact source SHA, OS/build/kernel, filesystem, command/run, outcome and sentinel hashes. These are test specifications only; no execution evidence is claimed.

### 9.6 Review and acceptance status

Lead Engineer / Boardroom is the designated architecture and contract reviewer. This is a single-reviewer review; no independent Windows/Linux reviewer is appointed. The platform matrix is a candidate/qualification plan, not an approved support matrix. #189 remains OPEN / NOT ACCEPTED; #169 remains HIGH / RELEASE BLOCKER. #171/#172 remain research-only until #189 acceptance. No native mutation prototype, live-workspace mutation, merge, release or Arvelo execution is authorized.

### 9.7 Current authoritative references checked

- Linux kernel Landlock userspace API and ABI feature descriptions: https://www.kernel.org/doc/html/latest/userspace-api/landlock.html
- Linux man-pages Landlock ABI/kernel mapping: https://www.kernel.org/pub/linux/docs/man-pages/book/man-pages-6.16.pdf
- Microsoft FILE_RENAME_INFO and RootDirectory semantics: https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_rename_info
- Microsoft NtCreateFile: https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile
