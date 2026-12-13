import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const BLOCKED_DIRS = new Set([".git", "node_modules", ".ssh", ".aws", ".azure", ".config", "secrets", "credentials"]);
const BLOCKED_FILES = new Set([".npmrc", ".pypirc", ".netrc", ".git-credentials", "credentials.json", "secrets.json", "id_rsa", "id_ed25519", "id_ecdsa"]);
const MAX_FILE_BYTES = 256 * 1024;

export function assertSafeRelativePath(value: string): void {
  if (!value || value.includes(String.fromCharCode(0)) || path.isAbsolute(value)) throw new Error("A valid workspace-relative path is required.");
  const segments = value.replaceAll("\\", "/").split("/").filter(Boolean);
  if (segments.some(s => s === "..")) throw new Error("Path traversal is not permitted.");
  for (const segment of segments) {
    const name = segment.toLowerCase();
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
  if (!(await stat(canonical)).isFile()) throw new Error("Only regular files are supported.");
  return canonical;
}

export async function readWorkspaceFile(root: string, relativePath: string) {
  const absolute = await resolveWorkspaceFile(root, relativePath);
  const buffer = await readFile(absolute);
  if (buffer.byteLength > MAX_FILE_BYTES) throw new Error("File exceeds the 256 KB limit.");
  if (buffer.includes(0)) throw new Error("Binary files are not supported.");
  return { path: relativePath, sha256: createHash("sha256").update(buffer).digest("hex"), content: buffer.toString("utf8") };
}

export async function replaceWorkspaceFile(root: string, relativePath: string, content: string, expectedSha256: string) {
  assertSafeRelativePath(relativePath);
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) throw new Error("Write exceeds the 256 KB limit.");
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error("A valid expected SHA-256 is required.");
  const absolute = await resolveWorkspaceFile(root, relativePath);
  const previous = await readFile(absolute);
  const previousSha256 = createHash("sha256").update(previous).digest("hex");
  if (previousSha256.toLowerCase() !== expectedSha256.toLowerCase()) throw new Error("File changed since it was read. Re-read and prepare a new change.");

  const auditRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "TheBridge");
  const backupRoot = path.join(auditRoot, "backups");
  await mkdir(backupRoot, { recursive: true });
  const backupId = randomUUID();
  await writeFile(path.join(backupRoot, backupId + ".bak"), previous, { flag: "wx", mode: 0o600 });
  const temp = path.join(path.dirname(absolute), "." + path.basename(absolute) + "." + randomUUID() + ".bridge-tmp");
  try {
    await writeFile(temp, content, { encoding: "utf8", flag: "wx" });
    await rename(temp, absolute);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  const newSha256 = createHash("sha256").update(content, "utf8").digest("hex");
  await writeFile(path.join(auditRoot, "audit.jsonl"),
    JSON.stringify({ at: new Date().toISOString(), action: "replace_file", path: relativePath, previousSha256, newSha256, backupId }) + "\n",
    { flag: "a", mode: 0o600 });
  return { path: relativePath, previousSha256, newSha256, backupId };
}
