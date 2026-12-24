import type { DashboardAssignment, DashboardSnapshot } from "./dashboard.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}
function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
function isOptionalString(record: Record<string, unknown>, key: string): boolean {
  return record[key] === undefined || typeof record[key] === "string";
}
function isFailureDiagnosis(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return typeof value.category === "string" &&
    typeof value.retryable === "boolean" &&
    typeof value.severity === "string" &&
    typeof value.summary === "string" &&
    typeof value.recommendedAction === "string";
}
function isDashboardAssignment(value: unknown): value is DashboardAssignment {
  if (!isRecord(value)) return false;
  if (typeof value.assignmentId !== "string" || value.assignmentId.length === 0) return false;
  if (!isNonNegativeSafeInteger(value.issueNumber) || value.issueNumber === 0) return false;
  if (typeof value.state !== "string" || value.state.length === 0) return false;
  if (!isNonNegativeSafeInteger(value.checkpoint) || !isNonNegativeSafeInteger(value.totalSteps)) return false;
  if (value.checkpoint > value.totalSteps) return false;
  if (!isStringArray(value.completedStepIds) || !isStringArray(value.dependsOn) ||
      !isStringArray(value.validationStepIds)) return false;
  if (typeof value.slotHeld !== "boolean" || !isFailureDiagnosis(value.failureDiagnosis)) return false;
  for (const key of ["currentStepId", "startedAt", "lastActivityAt", "failedStepId", "error"]) {
    if (!isOptionalString(value, key)) return false;
  }
  if (value.elapsedMs !== undefined &&
      (typeof value.elapsedMs !== "number" || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0)) return false;
  return true;
}
function isIsolation(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value) || typeof value.state !== "string" ||
      typeof value.enabled !== "boolean" || typeof value.executionAvailable !== "boolean" ||
      !Array.isArray(value.blockers)) return false;
  return value.blockers.every(blocker => isRecord(blocker) &&
    typeof blocker.gate === "string" && typeof blocker.reason === "string");
}

/** Reject malformed child-process snapshots before they reach the dashboard tree. */
export function parseDashboardSnapshot(value: unknown): DashboardSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  const message = value;
  if (message.type !== "dashboard_snapshot" ||
      typeof message.recordedAt !== "string" || !Number.isFinite(Date.parse(message.recordedAt)) ||
      (typeof message.workspaceRoot !== "string" && message.workspaceRoot !== null) ||
      (typeof message.gitBranch !== "string" && message.gitBranch !== null) ||
      !isStringArray(message.workspaceFilesChanged) ||
      !Array.isArray(message.assignments) || !isIsolation(message.isolation)) return undefined;

  if (message.availability === "unavailable") {
    if (typeof message.unavailableReason !== "string" || message.unavailableReason.trim().length === 0) return undefined;
    if (message.maxSlots !== null || message.occupiedSlots !== null || message.pendingApprovals !== null) return undefined;
    if (message.assignments.length !== 0) return undefined;
    return message as unknown as DashboardSnapshot;
  }

  if (message.availability !== undefined && message.availability !== "available") return undefined;
  if (![message.maxSlots, message.occupiedSlots, message.pendingApprovals].every(isNonNegativeSafeInteger)) return undefined;
  if ((message.maxSlots as number) === 0 ||
      (message.occupiedSlots as number) > (message.maxSlots as number)) return undefined;
  if (!message.assignments.every(isDashboardAssignment)) return undefined;
  return message as unknown as DashboardSnapshot;
}
