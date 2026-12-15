import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, realpath, rename, rm, stat, lstat, writeFile, unlink, readdir } from "node:fs/promises";
import { TextDecoder } from "node:util";
import path from "node:path";
import os from "node:os";

const BLOCKED_DIRS = new Set([".git", "node_modules", ".ssh", ".aws", ".azure", ".config", "secrets", "credentials"]);
const BLOCKED_FILES = new Set([".npmrc", ".pypirc", ".netrc", ".git-credentials", "credentials.json", "secrets.json", "id_rsa", "id_ed25519", "id_ecdsa"]);
const DEFAULT_MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024;
const HARD_MAX_TEXT_FILE_BYTES = 50 * 1024 * 1024;

function maxTextFileBytes(): number {
  const configured = process.env.BRIDGE_MAX_TEXT_FILE_BYTES;
  if (!configured) return DEFAULT_MAX_TEXT_FILE_BYTES;
  const parsed = Number(configured);
  return Number.isSafeInteger(parsed) && parsed >= 1024 * 1024 && parsed <= HARD_MAX_TEXT_FILE_BYTES
    ? parsed
    : DEFAULT_MAX_TEXT_FILE_BYTES;
}
const BACKUP_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type BackupMetadata = {
  schemaVersion: 1; backupId: string; workspacePath: string; relativePath: string;
  sha256: string; createdAt: string; expiresAt: string;
};

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const MAX_BACKUP_METADATA_BYTES = 64 * 1024;

async function readBoundedFile(filePath: string, limit: number, label: string): Promise<Buffer> {
  // Bind the read to the exact regular file observed during validation. This
  // rejects symlink/hard-link substitutions and detects a path swap between
  // lstat and open before any bytes are consumed.
  const pathInfo = await lstat(filePath);
  if (!pathInfo.isFile() || pathInfo.isSymbolicLink()) throw new Error(`${label} is not a regular, non-symlink file.`);
  if (pathInfo.nlink > 1) throw new Error(`${label} is hard-linked; refusing an ambiguous filesystem alias.`);
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1 ||
        info.dev !== pathInfo.dev || info.ino !== pathInfo.ino) {
      throw new Error(`${label} changed identity or became linked while it was being opened.`);
    }
    if (info.size > limit) throw new Error(`${label} exceeds the configured text-file limit.`);
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, limit - total + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > limit) throw new Error(`${label} exceeds the configured text-file limit.`);
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally { await handle.close(); }
}

function assertUtf8Text(bytes: Buffer, label: string): void {
  if (bytes.includes(0)) throw new Error(`${label}: binary files are not supported.`);
  try { UTF8_DECODER.decode(bytes); }
  catch { throw new Error(`${label}: file is not valid UTF-8 text.`); }
}

function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}
function storageRoot(): string {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "TheBridge");
}
function backupRoot(): string { return path.join(storageRoot(), "backups"); }

async function validatedBackupRoot(): Promise<string> {
  const appRoot = storageRoot();
  const backups = backupRoot();
  await mkdir(backups, { recursive: true, mode: 0o700 });
  // lstat is intentional: realpath follows junctions/symlinks and can return
  // platform-specific canonical spellings (notably Windows extended paths).
  // Reject a link at either Bridge-owned directory boundary without comparing
  // those platform-specific path strings.
  for (const directory of [appRoot, backups]) {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error("Bridge backup storage contains a linked or redirected directory; refusing backup access.");
    }
  }
  return backups;
}

/** Read an existing backup directory without creating storage during inspection. */
async function existingBackupRoot(): Promise<string | undefined> {
  const appRoot = storageRoot();
  const backups = backupRoot();
  for (const directory of [appRoot, backups]) {
    let info;
    try { info = await lstat(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error("Bridge backup storage contains a linked or redirected directory; refusing backup inspection.");
    }
  }
  return backups;
}

async function createBackup(root: string, relativePath: string, bytes: Buffer): Promise<{ backupId: string; sha256: string }> {
  const canonicalRoot = await realpath(root);
  const backupId = randomUUID();
  const digest = sha256(bytes);
  const createdAt = new Date();
  const metadata: BackupMetadata = {
    schemaVersion: 1, backupId, workspacePath: canonicalRoot, relativePath,
    sha256: digest, createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + BACKUP_TTL_MS).toISOString()
  };
  const directory = await validatedBackupRoot();
  await writeFile(path.join(directory, backupId + ".bak"), bytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(directory, backupId + ".json"), JSON.stringify(metadata), { flag: "wx", mode: 0o600 });
  return { backupId, sha256: digest };
}

export async function atomicWrite(
  target: string,
  bytes: Buffer,
  beforeRenameForTesting?: () => Promise<void>
): Promise<void> {
  const parentPath = path.dirname(target);
  const parentInfo = await lstat(parentPath);
  const canonicalParent = await realpath(parentPath);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || canonicalParent !== parentPath) {
    throw new Error("Workspace parent changed or is linked; refusing atomic replacement.");
  }
  const targetInfo = await lstat(target);
  if (!targetInfo.isFile() || targetInfo.isSymbolicLink() || targetInfo.nlink > 1) {
    throw new Error("Workspace target is not a regular, unlinked file; refusing atomic replacement.");
  }
  const temp = path.join(parentPath, "." + path.basename(target) + "." + randomUUID() + ".bridge-tmp");
  try {
    const parentAgain = await realpath(parentPath);
    if (parentAgain !== canonicalParent) throw new Error("Workspace parent changed during atomic replacement.");
    await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
    // Deterministic race injection is used only by policy tests. Production
    // callers never provide this callback.
    await beforeRenameForTesting?.();
    const [latestParent, latestTarget] = await Promise.all([realpath(parentPath), lstat(target)]);
    if (latestParent !== canonicalParent) throw new Error("Workspace parent changed immediately before atomic replacement.");
    if (!latestTarget.isFile() || latestTarget.isSymbolicLink() || latestTarget.nlink > 1 ||
        latestTarget.dev !== targetInfo.dev || latestTarget.ino !== targetInfo.ino ||
        latestTarget.size !== targetInfo.size || latestTarget.mtimeMs !== targetInfo.mtimeMs ||
        latestTarget.ctimeMs !== targetInfo.ctimeMs) {
      throw new Error("Workspace target identity or content metadata changed immediately before atomic replacement; external changes were preserved.");
    }
    await rename(temp, target);
    if (await realpath(parentPath) !== canonicalParent) {
      throw new Error("Workspace parent changed during atomic replacement; verify the target manually.");
    }
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function assertSafeRelativePath(value: string): void {
  if (!value || value.includes(String.fromCharCode(0)) || path.isAbsolute(value)) throw new Error("A valid workspace-relative path is required.");
  const segments = value.replaceAll("\\", "/").split("/").filter(Boolean);
  if (segments.some(s => s === "..")) throw new Error("Path traversal is not permitted.");
  for (const segment of segments) {
    const name = segment.toLowerCase();
    if (process.platform === "win32" && (
      segment.includes(":") || /[. ]$/.test(segment) ||
      /^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(segment)
    )) {
      throw new Error("Windows drive, alternate-stream, trailing-dot/space and reserved device paths are not permitted.");
    }
    if (BLOCKED_DIRS.has(name) || BLOCKED_FILES.has(name) || name.startsWith(".env") ||
        name.endsWith(".pem") || name.endsWith(".key") || name.endsWith(".p12") || name.endsWith(".pfx")) {
      throw new Error("Protected or sensitive files and directories cannot be accessed.");
    }
  }
}

export async function resolveWorkspaceFile(root: string, relativePath: string): Promise<string> {
  assertSafeRelativePath(relativePath);
  const canonicalRoot = await realpath(root);
  const candidate = path.resolve(canonicalRoot, relativePath);
  const rel = path.relative(canonicalRoot, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Path escapes the configured workspace.");
  const canonical = await realpath(candidate);
  const canonicalRel = path.relative(canonicalRoot, canonical);
  if (canonicalRel.startsWith("..") || path.isAbsolute(canonicalRel)) throw new Error("Symlink target escapes the configured workspace.");
  assertSafeRelativePath(canonicalRel);
  const info = await stat(canonical);
  if (!info.isFile()) throw new Error("Only regular files are supported.");
  // A hard link inside the workspace can alias the same inode as a file outside
  // the workspace; realpath alone cannot reveal that boundary crossing.
  if (info.nlink > 1) throw new Error("Hard-linked files are not supported because they may alias content outside the workspace.");
  return canonical;
}

export async function readWorkspaceFile(root: string, relativePath: string) {
  const absolute = await resolveWorkspaceFile(root, relativePath);
  const buffer = await readBoundedFile(absolute, maxTextFileBytes(), "Workspace file");
  assertUtf8Text(buffer, "Workspace file");
  return { path: relativePath, sha256: sha256(buffer), content: buffer.toString("utf8") };
}

/**
 * Check every pending file mutation against the same workspace snapshot before
 * an assignment begins changing files. Per-operation checks still run at the
 * point of mutation to catch races after this preflight.
 */
export async function preflightAssignmentWorkspace(
  root: string,
  steps: readonly { id: string; operation: string; args: Record<string, unknown> }[]
): Promise<void> {
  const canonicalRoot = await realpath(root);
  const claimedTargets = new Set<string>();
  const plannedCreatedTargets = new Set<string>();
  // Windows and the default macOS filesystem are commonly case-insensitive.
  // Fold case on both to prevent aliases from bypassing duplicate-target preflight.
  const targetKey = (target: string): string => process.platform === "win32"
    ? target.toLowerCase()
    : process.platform === "darwin" ? target.normalize("NFD").toLowerCase() : target;

  const claimTarget = (target: string, stepId: string): void => {
    const key = targetKey(target);
    if (claimedTargets.has(key)) {
      throw new Error(`Assignment step "${stepId}" targets a file already scheduled for mutation; each file may be mutated only once per assignment.`);
    }
    claimedTargets.add(key);
  };

  for (const step of steps) {
    if (step.operation === "workspace.create") {
      const relativePath = step.args.path;
      if (typeof relativePath !== "string") throw new Error(`Assignment step "${step.id}" requires a create path.`);
      assertSafeRelativePath(relativePath);
      const candidate = path.resolve(canonicalRoot, relativePath);
      const parentPath = path.dirname(candidate);
      const parent = await realpath(parentPath);
      const parentRel = path.relative(canonicalRoot, parent);
      if (parentRel.startsWith("..") || path.isAbsolute(parentRel)) throw new Error("Parent directory escapes the configured workspace.");
      if (parentRel) assertSafeRelativePath(parentRel);
      const target = path.join(parent, path.basename(candidate));
      try {
        await lstat(target);
        throw new Error(`Assignment step "${step.id}" cannot create "${relativePath}" because the target already exists.`);
      } catch (error) {
        if (error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT") {
          // Missing target is the expected state for an exclusive create.
        } else {
          throw error;
        }
      }
      const parentAgain = await realpath(parentPath);
      if (parentAgain !== parent) throw new Error("Parent directory changed during assignment preflight.");
      claimTarget(target, step.id);
      plannedCreatedTargets.add(targetKey(target));
      continue;
    }

    if (step.operation === "workspace.write") {
      const relativePath = step.args.path;
      const expectedSha256 = step.args.expectedSha256;
      if (typeof relativePath !== "string" || typeof expectedSha256 !== "string") {
        throw new Error(`Assignment step "${step.id}" has an incomplete write precondition.`);
      }
      const current = await readWorkspaceFile(canonicalRoot, relativePath);
      if (current.sha256.toLowerCase() !== expectedSha256.toLowerCase()) {
        throw new Error(`Assignment step "${step.id}" expected SHA-256 does not match the current file "${relativePath}". No assignment files were changed.`);
      }
      claimTarget(await resolveWorkspaceFile(canonicalRoot, relativePath), step.id);
      continue;
    }

    if (step.operation === "workspace.restore") {
      const backupId = step.args.backupId;
      if (typeof backupId !== "string") throw new Error(`Assignment step "${step.id}" requires a backup ID.`);
      const inspected = await inspectWorkspaceBackup(canonicalRoot, backupId);
      claimTarget(inspected.target, step.id);
    }

    if (step.operation === "git.commit") {
      const paths = step.args.paths;
      if (!Array.isArray(paths)) throw new Error(`Assignment step "${step.id}" requires a commit path list.`);
      for (const relativePath of paths) {
        if (typeof relativePath !== "string") throw new Error(`Assignment step "${step.id}" contains an invalid commit path.`);
        assertSafeRelativePath(relativePath);
        const candidate = path.resolve(canonicalRoot, relativePath);
        const key = targetKey(candidate);
        if (plannedCreatedTargets.has(key)) continue;
        // Existing commit targets must resolve to safe regular files now. A path
        // that will only be created by a later step is not ready at this point.
        await resolveWorkspaceFile(canonicalRoot, relativePath);
      }
    }
  }
}

export async function createWorkspaceFile(root: string, relativePath: string, content: string) {
  assertSafeRelativePath(relativePath);
  if (content.includes(String.fromCharCode(0))) throw new Error("Binary files are not supported.");
  const bytes = Buffer.from(content, "utf8");
  if (bytes.byteLength > maxTextFileBytes()) throw new Error(`Write exceeds the configured text-file limit of ${Math.floor(maxTextFileBytes() / (1024 * 1024))} MB.`);
  const canonicalRoot = await realpath(root);
  const candidate = path.resolve(canonicalRoot, relativePath);
  const parentPath = path.dirname(candidate);
  const parent = await realpath(parentPath);
  const parentRel = path.relative(canonicalRoot, parent);
  if (parentRel.startsWith("..") || path.isAbsolute(parentRel)) throw new Error("Parent directory escapes the configured workspace.");
  if (parentRel) assertSafeRelativePath(parentRel);
  const target = path.join(parent, path.basename(candidate));
  // Revalidate immediately before the path-based create to narrow (but not eliminate)
  // the parent-directory TOCTOU window. Node does not expose portable openat-style
  // directory-relative creation on all supported Windows/macOS/Linux platforms.
  const parentAgain = await realpath(parentPath);
  if (parentAgain !== parent) throw new Error("Parent directory changed during file-creation validation; creation was rejected.");
  // wx is an exclusive create: it fails if the target already exists, including a dangling symlink.
  await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
  const newSha256 = sha256(bytes);
  try {
    const created = await readBoundedFile(target, maxTextFileBytes(), "Created file");
    assertUtf8Text(created, "Created file");
    if (sha256(created) !== newSha256) throw new Error("Created file failed post-write integrity verification.");
    await mkdir(storageRoot(), { recursive: true });
    await writeFile(path.join(storageRoot(), "audit.jsonl"),
      JSON.stringify({ at: new Date().toISOString(), action: "create_file", path: relativePath, newSha256 }) + "\n",
      { flag: "a", mode: 0o600 });
  } catch (failure) {
    // Remove only the exact bytes this operation created; never remove a subsequently changed file.
    try {
      const current = await readBoundedFile(target, maxTextFileBytes(), "Created file during cleanup");
      if (sha256(current) === newSha256) await unlink(target);
    } catch { /* Preserve the original failure and any file whose state is uncertain. */ }
    throw failure;
  }
  return { path: relativePath, newSha256, created: true };
}

export async function replaceWorkspaceFile(root: string, relativePath: string, content: string, expectedSha256: string) {
  assertSafeRelativePath(relativePath);
  if (content.includes(String.fromCharCode(0))) throw new Error("Binary files are not supported.");
  const bytes = Buffer.from(content, "utf8");
  if (bytes.byteLength > maxTextFileBytes()) throw new Error(`Write exceeds the configured text-file limit of ${Math.floor(maxTextFileBytes() / (1024 * 1024))} MB.`);
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error("A valid expected SHA-256 is required.");
  const absolute = await resolveWorkspaceFile(root, relativePath);
  const previous = await readBoundedFile(absolute, maxTextFileBytes(), "Existing file");
  assertUtf8Text(previous, "Existing file");
  const previousSha256 = sha256(previous);
  if (previousSha256.toLowerCase() !== expectedSha256.toLowerCase()) throw new Error("File changed since it was read. Re-read and prepare a new change.");
  const backup = await createBackup(root, relativePath, previous);
  // Recheck the optimistic precondition after backup creation and immediately
  // before replacement so an external edit during backup preparation is not lost.
  const latestBeforeWrite = await readBoundedFile(absolute, maxTextFileBytes(), "Existing file before replacement");
  assertUtf8Text(latestBeforeWrite, "Existing file before replacement");
  if (sha256(latestBeforeWrite) !== previousSha256) {
    throw new Error(`File changed during replacement preparation. No replacement was applied. Safety backup retained: ${backup.backupId}.`);
  }
  await atomicWrite(absolute, bytes);
  const newSha256 = sha256(bytes);
  try {
    await mkdir(storageRoot(), { recursive: true });
    await writeFile(path.join(storageRoot(), "audit.jsonl"),
      JSON.stringify({ at: new Date().toISOString(), action: "replace_file", path: relativePath, previousSha256, newSha256, backupId: backup.backupId }) + "\n",
      { flag: "a", mode: 0o600 });
  } catch (failure) {
    // A replacement is not committed until its audit record is durable. Roll
    // back only if the target still contains the exact bytes written here.
    try {
      const latest = await readBoundedFile(absolute, maxTextFileBytes(), "Replaced file during rollback");
      assertUtf8Text(latest, "Replaced file during rollback");
      if (sha256(latest) !== newSha256) {
        throw new Error("Target changed after replacement; refusing to overwrite the newer content during rollback.");
      }
      await atomicWrite(absolute, previous);
      const rolledBack = await readBoundedFile(absolute, maxTextFileBytes(), "Rolled-back file");
      assertUtf8Text(rolledBack, "Rolled-back file");
      const rollbackSha256 = sha256(rolledBack);
      if (rollbackSha256 !== previousSha256) throw new Error("Rollback hash verification failed.");
      throw new Error(
        `Replacement did not commit because audit persistence failed; the original target was atomically restored and verified (SHA-256 ${rollbackSha256}). Backup retained: ${backup.backupId}. Cause: ${failure instanceof Error ? failure.message : "unknown failure"}`
      );
    } catch (rollbackFailure) {
      if (rollbackFailure instanceof Error && rollbackFailure.message.startsWith("Replacement did not commit")) throw rollbackFailure;
      throw new Error(
        `CRITICAL: replacement audit failed and rollback could not be verified. Target may require manual recovery. Backup ID: ${backup.backupId}. Original SHA-256: ${previousSha256}. Replacement error: ${failure instanceof Error ? failure.message : "unknown"}; rollback error: ${rollbackFailure instanceof Error ? rollbackFailure.message : "unknown"}`
      );
    }
  }
  return { path: relativePath, previousSha256, newSha256, backupId: backup.backupId };
}

export async function inspectWorkspaceBackup(root: string, backupId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(backupId)) throw new Error("Invalid backup ID.");
  const canonicalRoot = await realpath(root);
  const directory = await validatedBackupRoot();
  const metaPath = path.join(directory, backupId + ".json");
  let metadata: BackupMetadata;
  try { const metadataBytes = await readBoundedFile(metaPath, MAX_BACKUP_METADATA_BYTES, "Backup metadata"); assertUtf8Text(metadataBytes, "Backup metadata"); metadata = JSON.parse(metadataBytes.toString("utf8")) as BackupMetadata; }
  catch { throw new Error("Unknown backup ID or backup metadata is unavailable."); }
  if (!metadata || typeof metadata !== "object" || metadata.schemaVersion !== 1 ||
      metadata.backupId !== backupId || typeof metadata.workspacePath !== "string" || !metadata.workspacePath ||
      typeof metadata.relativePath !== "string" || typeof metadata.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(metadata.sha256) ||
      typeof metadata.createdAt !== "string" || typeof metadata.expiresAt !== "string") {
    throw new Error("Backup metadata is invalid.");
  }
  const createdMs = Date.parse(metadata.createdAt);
  const expiresMs = Date.parse(metadata.expiresAt);
  if (!Number.isFinite(createdMs) || !Number.isFinite(expiresMs) || expiresMs <= createdMs || expiresMs - createdMs > BACKUP_TTL_MS) throw new Error("Backup metadata contains an invalid retention window.");
  if (Date.now() > expiresMs) throw new Error("Backup has expired; backups are retained for 30 days and are not automatically deleted.");
  if (metadata.workspacePath !== canonicalRoot) throw new Error("Backup belongs to a different workspace.");
  assertSafeRelativePath(metadata.relativePath);
  const target = await resolveWorkspaceFile(canonicalRoot, metadata.relativePath);
  const backupBytes = await readBoundedFile(path.join(directory, backupId + ".bak"), maxTextFileBytes(), "Backup");
  assertUtf8Text(backupBytes, "Backup");
  if (sha256(backupBytes) !== metadata.sha256) throw new Error("Backup integrity check failed; stored SHA-256 does not match metadata.");
  return { metadata, target, backupBytes };
}

/**
 * Enumerate recovery points bound to the selected workspace. Each entry is
 * integrity-checked before it is presented as restorable. Invalid or expired
 * entries are reported as unavailable and are never silently offered as safe.
 */
export async function listWorkspaceBackups(root: string): Promise<{
  backups: Array<{
    backupId: string;
    relativePath?: string;
    sha256?: string;
    createdAt?: string;
    expiresAt?: string;
    integrityVerified: boolean;
    reason?: string;
  }>;
  truncated: boolean;
}> {
  await realpath(root);
  const directory = await existingBackupRoot();
  if (!directory) return { backups: [], truncated: false };
  const entries = await readdir(directory, { withFileTypes: true });
  const allMetadataFiles = entries.filter(entry =>
    entry.isFile() && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/i.test(entry.name)
  );
  const metadataFiles = allMetadataFiles.slice(0, 500);
  const backups: Array<{
    backupId: string;
    relativePath?: string;
    sha256?: string;
    createdAt?: string;
    expiresAt?: string;
    integrityVerified: boolean;
    reason?: string;
  }> = [];
  for (const entry of metadataFiles) {
    const backupId = entry.name.slice(0, -5);
    try {
      const { metadata } = await inspectWorkspaceBackup(root, backupId);
      backups.push({
        backupId,
        relativePath: metadata.relativePath,
        sha256: metadata.sha256,
        createdAt: metadata.createdAt,
        expiresAt: metadata.expiresAt,
        integrityVerified: true
      });
    } catch (error) {
      backups.push({
        backupId,
        integrityVerified: false,
        reason: error instanceof Error ? error.message.slice(0, 300) : "Backup could not be verified."
      });
    }
  }
  backups.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return { backups, truncated: allMetadataFiles.length > metadataFiles.length };
}

export async function restoreWorkspaceBackup(root: string, backupId: string, approvedSnapshot?: BackupMetadata) {
  const { metadata, target, backupBytes } = await inspectWorkspaceBackup(root, backupId);
  if (approvedSnapshot && (
    approvedSnapshot.schemaVersion !== metadata.schemaVersion ||
    approvedSnapshot.backupId !== metadata.backupId ||
    approvedSnapshot.workspacePath !== metadata.workspacePath ||
    approvedSnapshot.relativePath !== metadata.relativePath ||
    approvedSnapshot.sha256.toLowerCase() !== metadata.sha256.toLowerCase() ||
    approvedSnapshot.createdAt !== metadata.createdAt ||
    approvedSnapshot.expiresAt !== metadata.expiresAt
  )) {
    throw new Error("Backup metadata changed after approval; restoration was rejected and no target-file changes were made.");
  }
  const current = await readBoundedFile(target, maxTextFileBytes(), "Current file");
  assertUtf8Text(current, "Current file");
  const preRestoreSha256 = sha256(current);
  const safetyBackup = await createBackup(root, metadata.relativePath, current);
  // Re-check immediately before replacement so a concurrent external edit is not silently overwritten.
  const latest = await readBoundedFile(target, maxTextFileBytes(), "Current file");
  if (sha256(latest) !== preRestoreSha256) {
    throw new Error("Target changed during restore preparation; no restoration was applied. The safety backup was retained.");
  }
  await atomicWrite(target, backupBytes);
  let restoredSha256: string;
  try {
    const restored = await readBoundedFile(target, maxTextFileBytes(), "Restored file");
    assertUtf8Text(restored, "Restored file");
    restoredSha256 = sha256(restored);
    if (restoredSha256 !== metadata.sha256) throw new Error("Post-restore integrity verification failed.");
    await mkdir(storageRoot(), { recursive: true });
    await writeFile(path.join(storageRoot(), "audit.jsonl"),
      JSON.stringify({ at: new Date().toISOString(), action: "restore_file", path: metadata.relativePath, backupId, preRestoreSha256, restoredSha256, safetyBackupId: safetyBackup.backupId }) + "\n",
      { flag: "a", mode: 0o600 });
  } catch (failure) {
    // The restore is not committed until both verification and audit persistence succeed.
    // Roll back to the exact pre-restore bytes preserved in the safety backup.
    try {
      // Do not overwrite an external edit made after restoration. Roll back only
      // while the target still contains the exact restored bytes from this operation.
      const latestDuringRollback = await readBoundedFile(target, maxTextFileBytes(), "Restored file during rollback");
      assertUtf8Text(latestDuringRollback, "Restored file during rollback");
      if (sha256(latestDuringRollback) !== metadata.sha256) {
        throw new Error("Target changed after restore; refusing to overwrite newer content during rollback.");
      }
      await atomicWrite(target, current);
      const rolledBack = await readBoundedFile(target, maxTextFileBytes(), "Rolled-back file");
      assertUtf8Text(rolledBack, "Rolled-back file");
      const rollbackSha256 = sha256(rolledBack);
      if (rollbackSha256 !== preRestoreSha256) throw new Error("Rollback hash verification failed.");
      throw new Error(
        `Restore did not commit because verification/audit failed; the original target was atomically restored and verified (SHA-256 ${rollbackSha256}). Safety backup retained: ${safetyBackup.backupId}. Cause: ${failure instanceof Error ? failure.message : "unknown failure"}`
      );
    } catch (rollbackFailure) {
      if (rollbackFailure instanceof Error && rollbackFailure.message.startsWith("Restore did not commit")) throw rollbackFailure;
      throw new Error(
        `CRITICAL: restore verification/audit failed and rollback could not be verified. Target may require manual recovery. Safety backup ID: ${safetyBackup.backupId}. Original SHA-256: ${preRestoreSha256}. Restore error: ${failure instanceof Error ? failure.message : "unknown"}; rollback error: ${rollbackFailure instanceof Error ? rollbackFailure.message : "unknown"}`
      );
    }
  }
  return { path: metadata.relativePath, backupId, preRestoreSha256, restoredSha256, safetyBackupId: safetyBackup.backupId };
}
