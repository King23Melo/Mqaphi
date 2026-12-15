import * as vscode from "vscode";

export interface RecoveryBackup {
  backupId: string;
  relativePath?: string;
  sha256?: string;
  createdAt?: string;
  expiresAt?: string;
  integrityVerified: boolean;
  reason?: string;
}

export interface RecoverySnapshot {
  workspaceRoot: string | null;
  backups: RecoveryBackup[];
  truncated: boolean;
  refreshedAt: string;
  error?: string;
}

interface RecoveryNode {
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  children?: RecoveryNode[];
}

class RecoveryTreeItem extends vscode.TreeItem {
  constructor(readonly node: RecoveryNode) {
    super(
      node.label,
      node.children?.length
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None
    );
    if (node.description !== undefined) this.description = node.description;
    this.tooltip = node.tooltip ?? node.label;
    if (node.icon) this.iconPath = new vscode.ThemeIcon(node.icon);
  }
}

/** Read-only recovery inventory. Actual restoration remains a separately approved operation. */
export class MqaphiRecoveryProvider implements vscode.TreeDataProvider<RecoveryTreeItem>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<RecoveryTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.changed.event;
  private snapshot: RecoverySnapshot | undefined;

  update(snapshot: RecoverySnapshot): void {
    this.snapshot = snapshot;
    this.changed.fire();
  }

  clear(): void {
    this.snapshot = undefined;
    this.changed.fire();
  }

  getTreeItem(element: RecoveryTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: RecoveryTreeItem): RecoveryTreeItem[] {
    if (element) return (element.node.children ?? []).map(node => new RecoveryTreeItem(node));
    if (!this.snapshot) {
      return [new RecoveryTreeItem({
        label: "Recovery inventory not loaded",
        description: "Run Mqaphi: Refresh Recovery Centre",
        icon: "history"
      })];
    }

    const snapshot = this.snapshot;
    const backups = snapshot.backups.map(backup => {
      const details: RecoveryNode[] = [
        { label: `Backup ID: ${backup.backupId}`, icon: "key" },
        { label: `Target: ${backup.relativePath ?? "unavailable"}`, icon: "file" },
        { label: `SHA-256: ${backup.sha256 ?? "unavailable"}`, icon: "hash" },
        { label: `Created: ${backup.createdAt ?? "unknown"}`, icon: "calendar" },
        { label: `Expires: ${backup.expiresAt ?? "unknown"}`, icon: "clock" }
      ];
      if (backup.reason) details.push({ label: `Unavailable: ${backup.reason}`, icon: "warning" });
      return {
        label: backup.relativePath ?? backup.backupId,
        description: backup.integrityVerified ? "verified" : "unavailable",
        tooltip: backup.backupId,
        icon: backup.integrityVerified ? "shield-check" : "shield-alert",
        children: details
      };
    });

    const roots: RecoveryNode[] = [
      {
        label: "Workspace",
        description: snapshot.workspaceRoot ?? "identity unavailable",
        icon: snapshot.workspaceRoot ? "folder" : "shield-alert"
      },
      {
        label: `Recovery points (${snapshot.backups.length})`,
        description: snapshot.truncated ? "First 500 entries shown" : `Refreshed ${new Date(snapshot.refreshedAt).toLocaleTimeString()}`,
        icon: "history",
        children: backups
      }
    ];
    if (snapshot.error) roots.push({ label: `Inventory error: ${snapshot.error}`, icon: "warning" });
    if (snapshot.truncated) roots.push({ label: "Inventory truncated at 500 metadata entries.", icon: "alert-circle" });
    return roots.map(node => new RecoveryTreeItem(node));
  }

  dispose(): void {
    this.changed.dispose();
  }
}
