export interface CompleteLines {
  lines: string[];
  remainder: string;
}

/** Split complete child-process stdout lines while preserving a partial final line. */
export function splitCompleteLines(buffer: string): CompleteLines {
  const parts = buffer.split(/\r?\n/);
  return {
    lines: parts.slice(0, -1),
    remainder: parts.at(-1) ?? ""
  };
}

/** Validate dashboard events before replacing the last known-good tree snapshot. */
export function isDashboardSnapshotMessage(message: Record<string, unknown>): boolean {
  const commonFieldsValid = message.type === "dashboard_snapshot" &&
    typeof message.recordedAt === "string" &&
    (typeof message.workspaceRoot === "string" || message.workspaceRoot === null) &&
    (typeof message.gitBranch === "string" || message.gitBranch === null) &&
    Array.isArray(message.workspaceFilesChanged);
  const unavailableSnapshotValid = message.availability === "unavailable" &&
    typeof message.unavailableReason === "string" && message.unavailableReason.length > 0 &&
    message.maxSlots === null && message.occupiedSlots === null &&
    message.pendingApprovals === null && Array.isArray(message.assignments) &&
    message.assignments.length === 0;
  const availableSnapshotValid = (message.availability === undefined || message.availability === "available") &&
    Number.isInteger(message.maxSlots) && Number.isInteger(message.occupiedSlots) &&
    Number.isInteger(message.pendingApprovals) && Array.isArray(message.assignments);
  return commonFieldsValid && (unavailableSnapshotValid || availableSnapshotValid);
}

export interface DashboardUnavailableRow {
  label: string;
  description: string;
  tooltip: string;
}

/** Produce the only dashboard row permitted while authoritative state is unavailable. */
export function dashboardUnavailableRow(snapshot: {
  availability?: "available" | "unavailable";
  unavailableReason?: string;
  recordedAt: string;
}): DashboardUnavailableRow | undefined {
  if (snapshot.availability !== "unavailable") return undefined;
  return {
    label: "Mqaphi status unavailable",
    description: snapshot.unavailableReason ?? "Durable assignment state could not be fully reconstructed.",
    tooltip: `Snapshot recorded at ${snapshot.recordedAt}; capacity and assignment details are intentionally suppressed.`
  };
}
