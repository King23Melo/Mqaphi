import path from "node:path";

export interface WorkspaceFolderLike {
  uri: { fsPath: string };
}

export function resolveWorkspaceRoot(folders: readonly WorkspaceFolderLike[]): string | undefined {
  if (folders.length !== 1) return undefined;
  return path.resolve(folders[0]!.uri.fsPath);
}
