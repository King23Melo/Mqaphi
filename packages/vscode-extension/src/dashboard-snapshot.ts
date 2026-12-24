export interface DashboardSnapshotMessage {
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
  assignments: unknown[];
}

export interface DashboardUnavailablePresentation {
  label: string;
  description: string;
  tooltip: string;
}

export function parseDashboardSnapshot(value: unknown): DashboardSnapshotMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const message = value as Record<string, unknown>;
  const commonFieldsValid = message.type === "dashboard_snapshot" &&
    typeof message.recordedAt === "string" &&
    (typeof message.workspaceRoot === "string" || message.workspaceRoot === null) &&
    (typeof message.gitBranch === "string" || message.gitBranch === null) &&
    Array.isArray(message.workspaceFilesChanged);
  if (!commonFieldsValid || !Array.isArray(message.assignments)) return undefined;

  const unavailableValid = message.availability === "unavailable" &&
    typeof message.unavailableReason === "string" && message.unavailableReason.length > 0 &&
    message.maxSlots === null && message.occupiedSlots === null &&
    message.pendingApprovals === null && message.assignments.length === 0;
  const availableValid = (message.availability === undefined || message.availability === "available") &&
    Number.isInteger(message.maxSlots) && Number.isInteger(message.occupiedSlots) &&
    Number.isInteger(message.pendingApprovals);
  return unavailableValid || availableValid ? message as unknown as DashboardSnapshotMessage : undefined;
}

export function unavailableDashboardPresentation(
  snapshot: Pick<DashboardSnapshotMessage, "availability" | "unavailableReason" | "recordedAt">
): DashboardUnavailablePresentation | undefined {
  if (snapshot.availability !== "unavailable") return undefined;
  return {
    label: "Mqaphi status unavailable",
    description: snapshot.unavailableReason ?? "Durable assignment state could not be fully reconstructed.",
    tooltip: `Snapshot recorded at ${snapshot.recordedAt}; capacity and assignment details are intentionally suppressed.`
  };
}
