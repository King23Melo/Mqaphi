import type { DashboardSnapshot } from "./dashboard.js";

/**
 * Validate the dashboard event boundary before allowing untrusted child-process
 * output to replace the extension's last known status.
 *
 * Unavailable snapshots must be deliberately empty: stale assignments or
 * capacity values are rejected rather than rendered as current information.
 */
export function parseDashboardSnapshot(value: unknown): DashboardSnapshot | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const message = value as Record<string, unknown>;
  const commonFieldsValid =
    message.type === "dashboard_snapshot" &&
    typeof message.recordedAt === "string" &&
    (typeof message.workspaceRoot === "string" || message.workspaceRoot === null) &&
    (typeof message.gitBranch === "string" || message.gitBranch === null) &&
    Array.isArray(message.workspaceFilesChanged) &&
    Array.isArray(message.assignments);

  if (!commonFieldsValid) return undefined;

  const unavailable = message.availability === "unavailable";
  if (unavailable) {
    if (typeof message.unavailableReason !== "string" || message.unavailableReason.trim().length === 0) return undefined;
    if (message.maxSlots !== null || message.occupiedSlots !== null || message.pendingApprovals !== null) return undefined;
    if ((message.assignments as unknown[]).length !== 0) return undefined;
    return message as unknown as DashboardSnapshot;
  }

  const availabilityValid = message.availability === undefined || message.availability === "available";
  const capacityValid = [message.maxSlots, message.occupiedSlots, message.pendingApprovals]
    .every(value => Number.isSafeInteger(value) && (value as number) >= 0);
  if (!availabilityValid || !capacityValid) return undefined;
  if ((message.occupiedSlots as number) > (message.maxSlots as number)) return undefined;
  return message as unknown as DashboardSnapshot;
}
