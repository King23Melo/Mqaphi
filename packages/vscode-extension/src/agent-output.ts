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
  const commonFieldsValid = typeof message.recordedAt === "string" &&
    (typeof message.workspaceRoot === "string" || message.workspaceRoot === null) &&
    (typeof message.gitBranch === "string" || message.gitBranch === null) &&
    Array.isArray(message.workspaceFilesChanged);
  const unavailableSnapshotValid = message.availability === "unavailable" &&
    typeof message.unavailableReason === "string" &&
    message.maxSlots === null && message.occupiedSlots === null &&
    message.pendingApprovals === null && Array.isArray(message.assignments) &&
    message.assignments.length === 0;
  const availableSnapshotValid = (message.availability === undefined || message.availability === "available") &&
    Number.isInteger(message.maxSlots) && Number.isInteger(message.occupiedSlots) &&
    Number.isInteger(message.pendingApprovals) && Array.isArray(message.assignments);
  return commonFieldsValid && (unavailableSnapshotValid || availableSnapshotValid);
}
