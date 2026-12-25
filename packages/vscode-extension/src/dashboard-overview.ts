import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import type { DashboardSnapshot } from "./dashboard.js";

export type OverviewColumn = "queued" | "running" | "blocked" | "completed" | "unclassified";
export interface OverviewAssignment {
  assignmentId: string;
  issueNumber: number;
  state: string;
  column: OverviewColumn;
  steps: string;
  slotHeld: boolean;
  dependencies: string[];
  blocker?: string;
  failedStepId?: string;
  classificationNote?: string;
}
export interface DashboardOverviewModel {
  availability: "waiting" | "unavailable" | "available";
  message: string;
  recordedAt?: string;
  counts?: Record<OverviewColumn, number>;
  dataQuality?: string;
  slots?: string;
  workspace?: string;
  branch?: string;
  isolation?: string;
  blockers: string[];
  assignments: OverviewAssignment[];
}

const STATE_COLUMNS: Readonly<Record<string, OverviewColumn>> = Object.freeze({
  queued: "queued",
  running: "running",
  blocked: "blocked",
  "paused-at-checkpoint": "blocked",
  "agent-succeeded-awaiting-review": "blocked",
  "failed-awaiting-resolution": "blocked",
  "invalidated-dependency-review": "blocked",
  "lead-engineer-accepted": "completed",
  cancelled: "blocked",
  "reopened-ready-to-resume": "queued"
});

const BOARDROOM_ONLY_STATES = new Set(["planned", "failed", "awaiting-review", "rejected", "reopened", "accepted"]);

/** Pure, conservative projection. Unknown lifecycle states are never coerced. */
export function buildDashboardOverviewModel(snapshot?: DashboardSnapshot): DashboardOverviewModel {
  if (!snapshot) {
    return { availability: "waiting", message: "No dashboard snapshot has been received.", blockers: [], assignments: [] };
  }
  if (snapshot.availability === "unavailable") {
    return {
      availability: "unavailable",
      message: snapshot.unavailableReason ?? "The latest mailbox snapshot is unavailable.",
      recordedAt: snapshot.recordedAt,
      blockers: [snapshot.unavailableReason ?? "Snapshot unavailable"],
      assignments: []
    };
  }

  const counts: Record<OverviewColumn, number> = {
    queued: 0, running: 0, blocked: 0, completed: 0, unclassified: 0
  };
  const assignments = snapshot.assignments.map(item => {
    const column = STATE_COLUMNS[item.state] ?? "unclassified";
    counts[column] = (counts[column] ?? 0) + 1;
    const blockedDependencies = item.dependsOn.filter(id =>
      snapshot.assignments.find(candidate => candidate.assignmentId === id)?.state !== "lead-engineer-accepted"
    );
    const blocker = item.error ?? (blockedDependencies.length
      ? "Waiting for prerequisite(s): " + blockedDependencies.join(", ")
      : undefined);
    return {
      assignmentId: item.assignmentId,
      issueNumber: item.issueNumber,
      state: item.state,
      column,
      steps: `${item.checkpoint}/${item.totalSteps} steps`,
      slotHeld: item.slotHeld,
      dependencies: item.dependsOn,
      ...(blocker ? { blocker } : {}),
      ...(item.failedStepId ? { failedStepId: item.failedStepId } : {}),
      ...(BOARDROOM_ONLY_STATES.has(item.state) ? { classificationNote: "Boardroom lifecycle label; not a proven equivalent of a durable assignment state. Preserved as unclassified." } : {})
    };
  });
  // The current producer can skip a bridge-task issue when parseTask throws
  // before assignmentEnvelopeEstablished is set. The snapshot has no explicit
  // completeness marker, so an available snapshot is not proof of a complete
  // assignment inventory. Do not publish aggregate counts or capacity as totals.
  const validCapacity = false;
  const blockers = [
    ...assignments.filter(item => item.blocker).map(item => `${item.assignmentId}: ${item.blocker}`),
    ...(snapshot.isolation?.blockers ?? []).map(item => `${item.gate}: ${item.reason}`)
  ];
  return {
    availability: "available",
    message: "Snapshot received. Values below reflect the last recorded snapshot, not live component health.",
    recordedAt: snapshot.recordedAt,
    dataQuality: "Reported assignment rows only; the current snapshot contract does not prove that malformed task envelopes were included in reconstruction. Aggregate totals and slot capacity are withheld.",
    ...(validCapacity ? { slots: `${snapshot.occupiedSlots}/${snapshot.maxSlots} occupied` } : {}),
    ...(snapshot.workspaceRoot !== null ? { workspace: snapshot.workspaceRoot } : {}),
    ...(snapshot.gitBranch !== null ? { branch: snapshot.gitBranch } : {}),
    ...(snapshot.isolation ? { isolation: `${snapshot.isolation.state} · execution ${snapshot.isolation.executionAvailable ? "available" : "unavailable"}` } : {}),
    blockers,
    assignments
  };
}

export class MqaphiDashboardOverviewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private snapshot: DashboardSnapshot | undefined;

  constructor(private readonly extensionUri: vscode.Uri) {}

  update(snapshot: DashboardSnapshot): void {
    this.snapshot = snapshot;
    this.render();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media")]
    };
    this.render();
  }

  private render(): void {
    if (!this.view) return;
    const webview = this.view.webview;
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "dashboard-overview.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "dashboard-overview.css"));
    const nonce = randomUUID().replace(/-/g, "");
    const model = buildDashboardOverviewModel(this.snapshot);
    const payload = JSON.stringify(model).replace(/</g, "\\u003c");
    webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${style}">
<title>Mqaphi Engineering Command Centre</title>
</head>
<body>
<main id="app" aria-live="polite" aria-busy="false"></main>
<script nonce="${nonce}">window.mqaphiOverview = ${payload};</script>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
