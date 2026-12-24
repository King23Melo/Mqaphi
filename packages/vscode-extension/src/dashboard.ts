import * as vscode from "vscode";

export interface DashboardAssignment {
  assignmentId: string;
  issueNumber: number;
  state: string;
  checkpoint: number;
  totalSteps: number;
  currentStepId?: string;
  completedStepIds: string[];
  dependsOn: string[];
  slotHeld: boolean;
  startedAt?: string;
  lastActivityAt?: string;
  elapsedMs?: number;
  validationStepIds: string[];
  failedStepId?: string;
  error?: string;
  failureDiagnosis?: { category: string; retryable: boolean; severity: string; summary: string; recommendedAction: string };
}

export interface DashboardSnapshot {
  type: "dashboard_snapshot";
  recordedAt: string;
  availability?: "available" | "unavailable";
  unavailableReason?: string;
  workspaceRoot: string | null;
  gitBranch: string | null;
  workspaceFilesChanged: string[];
  maxSlots: number | null;
  occupiedSlots: number | null;
  pendingApprovals: number | null;
  assignments: DashboardAssignment[];
  isolation?: { state: string; enabled: boolean; executionAvailable: boolean; blockers: Array<{ gate: string; reason: string }> };
}

interface DashboardNode {
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  children?: DashboardNode[];
}

class DashboardTreeItem extends vscode.TreeItem {
  constructor(readonly node: DashboardNode) {
    super(
      node.label,
      node.children?.length
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None
    );
    if (node.description !== undefined) this.description = node.description;
    this.tooltip = node.tooltip ?? node.label;
    if (node.icon) this.iconPath = new vscode.ThemeIcon(node.icon);
    this.contextValue = node.children?.length ? "mqaphiDashboardGroup" : "mqaphiDashboardDetail";
  }
}

/**
 * Read-only presentation of the latest durable mailbox snapshot. The tree
 * never issues workspace mutations and makes stale snapshot time visible.
 */
export class MqaphiDashboardProvider implements vscode.TreeDataProvider<DashboardTreeItem>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<DashboardTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.changed.event;
  private snapshot: DashboardSnapshot | undefined;

  update(snapshot: DashboardSnapshot): void {
    this.snapshot = snapshot;
    this.changed.fire();
  }

  getTreeItem(element: DashboardTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: DashboardTreeItem): DashboardTreeItem[] {
    if (element) return (element.node.children ?? []).map(node => new DashboardTreeItem(node));
    if (!this.snapshot) {
      return [new DashboardTreeItem({
        label: "Waiting for Mqaphi status snapshot",
        description: "The first mailbox poll has not reported yet.",
        icon: "clock"
      })];
    }

    const snapshot = this.snapshot;
    if (snapshot.availability === "unavailable") {
      return [new DashboardTreeItem({
        label: "Mqaphi status unavailable",
        description: snapshot.unavailableReason ?? "Durable assignment state could not be fully reconstructed.",
        tooltip: `Snapshot recorded at ${snapshot.recordedAt}; capacity and assignment details are intentionally suppressed.`,
        icon: "alert-triangle"
      })];
    }
    const assignmentsById = new Map(snapshot.assignments.map(assignment => [assignment.assignmentId, assignment]));
    const assignments = snapshot.assignments.map(assignment => {
      const progress = `${assignment.checkpoint}/${assignment.totalSteps} steps`;
      const dependencyStates = assignment.dependsOn.map(id => {
        const dependency = assignmentsById.get(id);
        return `${id}: ${dependency?.state ?? "missing"}`;
      });
      const blockedBy = assignment.dependsOn.filter(id =>
        assignmentsById.get(id)?.state !== "lead-engineer-accepted"
      );
      const children: DashboardNode[] = [
        { label: `Issue #${assignment.issueNumber}`, icon: "issues" },
        { label: `Progress: ${progress}`, icon: "list-ordered" },
        { label: `Current step: ${assignment.currentStepId ?? "none"}`, icon: "play" },
        { label: `Execution slot: ${assignment.slotHeld ? "held" : "not held"}`, icon: assignment.slotHeld ? "lock" : "unlock" },
        { label: `Last activity: ${assignment.lastActivityAt ?? "unknown"}`, icon: "clock" },
        { label: `Elapsed: ${assignment.elapsedMs === undefined ? "not currently running" : Math.floor(assignment.elapsedMs / 1000) + "s"}`, icon: "timer" },
        { label: `Validation steps: ${assignment.validationStepIds.length ? assignment.validationStepIds.join(", ") : "none in plan"}`, icon: "test-tube" },
        { label: `Dependencies: ${dependencyStates.length ? dependencyStates.join("; ") : "none"}`, icon: "git-branch" }
      ];
      if (blockedBy.length) {
        children.push({ label: `Dependency gate: waiting for ${blockedBy.join(", ")}`, icon: "alert-circle" });
      }
      if (assignment.failedStepId) children.push({ label: `Failed step: ${assignment.failedStepId}`, icon: "alert-triangle" });
      if (assignment.error) children.push({ label: `Blocker: ${assignment.error}`, icon: "warning" });
      if (assignment.failureDiagnosis) {
        children.push({ label: `Diagnosis: ${assignment.failureDiagnosis.category} (${assignment.failureDiagnosis.severity})`, icon: assignment.failureDiagnosis.severity === "critical" ? "shield-alert" : "info" });
        children.push({ label: `Recovery guidance: ${assignment.failureDiagnosis.recommendedAction}`, icon: "wrench" });
        children.push({ label: `Automatic retry: ${assignment.failureDiagnosis.retryable ? "possible after checkpoint verification" : "blocked"}`, icon: "lock" });
      }
      return {
        label: `${assignment.assignmentId} — ${assignment.state}`,
        description: progress,
        tooltip: `Issue #${assignment.issueNumber}; ${progress}`,
        icon: assignment.state === "lead-engineer-accepted" ? "check" :
          assignment.state === "failed-awaiting-resolution" || assignment.state === "invalidated-dependency-review" ? "warning" : "circle-play",
        children
      };
    });

    const dependencyGraph = snapshot.assignments.map(assignment => {
      const dependents = snapshot.assignments.filter(candidate => candidate.dependsOn.includes(assignment.assignmentId)).map(candidate => candidate.assignmentId);
      const prerequisites = assignment.dependsOn.map(id => {
        const prerequisite = assignmentsById.get(id);
        return `${id} [${prerequisite?.state ?? "missing"}]`;
      });
      return {
        label: assignment.assignmentId,
        description: assignment.state,
        icon: assignment.state === "lead-engineer-accepted" ? "check" : "git-branch",
        children: [
          { label: `Prerequisites: ${prerequisites.length ? prerequisites.join(", ") : "none"}`, icon: "git-branch" },
          { label: `Dependents: ${dependents.length ? dependents.join(", ") : "none"}`, icon: "git-merge" }
        ]
      };
    });
    const isolation = snapshot.isolation;
    const isolationChildren: DashboardNode[] = [
      { label: `Execution: ${isolation?.executionAvailable ? "available" : "disabled"}`, icon: isolation?.executionAvailable ? "check" : "lock" },
      { label: `Qualification: ${isolation?.state ?? "status unavailable"}`, icon: "shield-alert" },
      ...(isolation?.blockers ?? []).map(blocker => ({ label: `${blocker.gate}: ${blocker.reason}`, icon: "alert-circle" }))
    ];

    return [
      new DashboardTreeItem({
        label: "Workspace",
        description: snapshot.workspaceRoot ?? "identity unavailable",
        tooltip: snapshot.workspaceRoot ?? "No verified active workspace",
        icon: snapshot.workspaceRoot ? "folder" : "shield-alert"
      }),
      new DashboardTreeItem({
        label: "Git branch",
        description: snapshot.gitBranch ?? "not available",
        icon: "git-branch"
      }),
      new DashboardTreeItem({
        label: "Workspace files changed",
        description: String(snapshot.workspaceFilesChanged.length),
        icon: "files",
        children: snapshot.workspaceFilesChanged.length
          ? snapshot.workspaceFilesChanged.map(file => ({ label: file, icon: "file" }))
          : [{ label: "No changed paths detected", icon: "check" }]
      }),
      new DashboardTreeItem({
        label: "Execution slots",
        description: `${snapshot.occupiedSlots ?? "unavailable"}/${snapshot.maxSlots ?? "unavailable"} occupied`,
        icon: "layers"
      }),
      new DashboardTreeItem({
        label: "Pending approvals",
        description: String(snapshot.pendingApprovals ?? "unavailable"),
        icon: "shield-check"
      }),
      new DashboardTreeItem({
        label: "Dependency graph",
        description: `${snapshot.assignments.length} assignments`,
        icon: "git-branch",
        children: dependencyGraph
      }),
      new DashboardTreeItem({
        label: "Isolated workspace safety",
        description: isolation?.enabled ? "enabled" : "disabled pending qualification",
        icon: isolation?.executionAvailable ? "check" : "lock",
        children: isolationChildren
      }),
      new DashboardTreeItem({
        label: `Assignments (${snapshot.assignments.length})`,
        description: `Updated ${new Date(snapshot.recordedAt).toLocaleTimeString()}`,
        icon: "list-checks",
        children: assignments
      })
    ];
  }

  dispose(): void {
    this.changed.dispose();
  }
}
