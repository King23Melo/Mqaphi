import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { resolveWorkspacePath } from "./policy.js";

const MAX_WRITE_BYTES = 256 * 1024;
const DENIED_NAMES = new Set([".env", ".env.local", ".env.production", "id_rsa", "id_ed25519", "credentials.json"]);
const DENIED_DIRS = new Set([".git", "node_modules", ".next", "dist", "coverage", ".vscode"]);

export interface WriteResult {
  path: string;
  previousSha256: string;
  newSha256: string;
  backupId: string;
}

export async function replaceWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
  content: string,
  expectedSha256: string
): Promise<WriteResult> {
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) throw new Error("Write exceeds the 256 KB limit.");
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error("A valid expected SHA-256 is required.");
  const segments = relativePath.replaceAll("\\", "/").split("/");
  if (segments.some(s => DENIED_DIRS.has(s.toLowerCase()) || DENIED_NAMES.has(s.toLowerCase()) || s.toLowerCase().startsWith(".env"))) {
    throw new Error("This path is protected and cannot be modified.");
  }
  const absolute = await resolveWorkspacePath(workspaceRoot, relativePath);
  const previous = await readFile(absolute);
  const previousSha256 = createHash("sha256").update(previous).digest("hex");
  if (previousSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error("File changed since it was read. Re-read it and prepare a new patch.");
  }

  const auditRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "TheBridge");
  const backupRoot = path.join(auditRoot, "backups");
  await mkdir(backupRoot, { recursive: true });
  const backupId = randomUUID();
  const backupPath = path.join(backupRoot, backupId + ".bak");
  await writeFile(backupPath, previous, { flag: "wx", mode: 0o600 });

  const tempPath = path.join(path.dirname(absolute), "." + path.basename(absolute) + "." + randomUUID() + ".bridge-tmp");
  try {
    await writeFile(tempPath, content, { encoding: "utf8", flag: "wx" });
    await rename(tempPath, absolute);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }

  const newSha256 = createHash("sha256").update(content, "utf8").digest("hex");
  await writeFile(path.join(auditRoot, "audit.jsonl"),
    JSON.stringify({ at: new Date().toISOString(), action: "replace_file", path: relativePath, previousSha256, newSha256, backupId }) + "\n",
    { flag: "a", mode: 0o600 });
  return { path: relativePath, previousSha256, newSha256, backupId };
}
