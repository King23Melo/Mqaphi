import { createHash } from "node:crypto";
import { invalidateDependents, validateDependencyGraph, type AssignmentState } from "./assignment-scheduler.js";

export interface DurableAssignment {
  schemaVersion: 2;
  /** Immutable ordered step IDs captured from the validated task envelope. */
  readonly declaredStepIds: readonly string[];
  /** Integrity digest for the ordered declared step IDs, independent of the task envelope hash. */
  declaredStepIdsSha256: string;
  assignmentId: string;
  issueNumber: number;
  taskId: string;
  dependsOn: string[];
  state: AssignmentState | "cancelled";
  revision: number;
  updatedAt: string;
  startedAt?: string;
  /** Last time the scheduler durably dispatched this assignment. */
  lastDispatchedAt?: string;
  readonly completedStepIds: readonly string[];
  nextStepIndex: number;
  slotHeld?: boolean;
  /** Durable test-only pause position; never inferred from an ordinary failure. */
  pausedAtCheckpoint?: number | undefined;
  failedStepId?: string | undefined;
  activeStepId?: string | undefined;
  /** SHA-256 of the immutable task envelope used to create this assignment. */
  planSha256?: string;
  /** Immutable identity copied from the current GitHub task envelope. */
  expectedWorkspaceRoot?: string;
  envelopeRevision?: number;
  error?: string;
  leadEngineer?: { decision: "accepted" | "rejected" | "resumed" | "cancelled"; actor: string; reason?: string; at: string };
  /** Evidence retained when a progressed schema-v1 record cannot prove its original plan. Never used for resume. */
  legacyUnverifiedCheckpoint?: { completedStepIds: string[]; nextStepIndex: number; activeStepId?: string; failedStepId?: string };
}
export type LeadEngineerCommand =
  | { action: "accept"; assignmentId: string }
  | { action: "reject"; assignmentId: string; reason: string }
  | { action: "resolve"; assignmentId: string; resolution: "resume" | "cancel"; reason?: string };

export function parseLeadEngineerCommand(body: string): LeadEngineerCommand | undefined {
  const match = body.trim().match(/^\/(?:mqaphi|bridge)\s+(accept|reject|resolve)\s+([A-Za-z0-9._-]{1,80})(?:\s+(resume|cancel))?(?:\s+--([\s\S]{0,500}))?\s*$/i);
  if (!match) return undefined;
  const action = match[1]!.toLowerCase(), assignmentId = match[2]!;
  const reason = match[4]?.trim();
  if (action === "accept") return { action, assignmentId };
  if (action === "reject") {
    if (!reason) throw new Error("Reject requires a reason after --.");
    return { action: "reject", assignmentId, reason };
  }
  const resolution = match[3]?.toLowerCase();
  if (resolution !== "resume" && resolution !== "cancel") throw new Error("Resolve requires either resume or cancel.");
  return { action: "resolve", assignmentId, resolution, ...(reason ? { reason } : {}) };
}

export function validateDurableAssignment(value: unknown): DurableAssignment {
  if (!value || typeof value !== "object") throw new Error("Invalid durable assignment record.");
  const record = value as DurableAssignment;
  const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(id);
  const validTimestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
  const validLeadEngineer = record.leadEngineer === undefined ||
    (!!record.leadEngineer && typeof record.leadEngineer === "object" &&
      ["accepted","rejected","resumed","cancelled"].includes(record.leadEngineer.decision) &&
      typeof record.leadEngineer.actor === "string" && /^[A-Za-z0-9-]{1,39}$/.test(record.leadEngineer.actor) &&
      validTimestamp(record.leadEngineer.at) &&
      (record.leadEngineer.reason === undefined || typeof record.leadEngineer.reason === "string"));
  if (record.schemaVersion !== 2 || !Array.isArray(record.declaredStepIds) ||
      record.declaredStepIds.length < 1 || record.declaredStepIds.length > 20 ||
      !record.declaredStepIds.every(id => typeof id === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(id)) ||
      new Set(record.declaredStepIds).size !== record.declaredStepIds.length ||
      !/^[a-f0-9]{64}$/.test(record.declaredStepIdsSha256) ||
      record.declaredStepIdsSha256 !== declaredStepIdsFingerprint(record.declaredStepIds) ||
      !validId(record.assignmentId) ||
      !Number.isInteger(record.issueNumber) || record.issueNumber < 1 ||
      !validId(record.taskId) || !Array.isArray(record.dependsOn) || !record.dependsOn.every(validId) ||
      new Set(record.dependsOn).size !== record.dependsOn.length ||
      !Array.isArray(record.completedStepIds) || !record.completedStepIds.every(validId) ||
      new Set(record.completedStepIds).size !== record.completedStepIds.length ||
      (record.activeStepId !== undefined && !validId(record.activeStepId)) ||
      (record.failedStepId !== undefined && !validId(record.failedStepId)) ||
      (record.pausedAtCheckpoint !== undefined && (!Number.isSafeInteger(record.pausedAtCheckpoint) || record.pausedAtCheckpoint < 1 || record.pausedAtCheckpoint !== record.nextStepIndex)) ||
      (record.slotHeld !== undefined && typeof record.slotHeld !== "boolean") ||
      (record.startedAt !== undefined && !validTimestamp(record.startedAt)) ||
      (record.lastDispatchedAt !== undefined && !validTimestamp(record.lastDispatchedAt)) ||
      (record.error !== undefined && typeof record.error !== "string") ||
      (record.legacyUnverifiedCheckpoint !== undefined &&
        (!record.legacyUnverifiedCheckpoint || typeof record.legacyUnverifiedCheckpoint !== "object" ||
          !Array.isArray(record.legacyUnverifiedCheckpoint.completedStepIds) ||
          !record.legacyUnverifiedCheckpoint.completedStepIds.every(validId) ||
          new Set(record.legacyUnverifiedCheckpoint.completedStepIds).size !== record.legacyUnverifiedCheckpoint.completedStepIds.length ||
          !Number.isSafeInteger(record.legacyUnverifiedCheckpoint.nextStepIndex) ||
          record.legacyUnverifiedCheckpoint.nextStepIndex < 0 ||
          (record.legacyUnverifiedCheckpoint.activeStepId !== undefined && !validId(record.legacyUnverifiedCheckpoint.activeStepId)) ||
          (record.legacyUnverifiedCheckpoint.failedStepId !== undefined && !validId(record.legacyUnverifiedCheckpoint.failedStepId)))) ||
      !validLeadEngineer ||
      (record.planSha256 !== undefined && !/^[a-f0-9]{64}$/.test(record.planSha256)) ||
      (record.expectedWorkspaceRoot !== undefined && (typeof record.expectedWorkspaceRoot !== "string" || !record.expectedWorkspaceRoot.trim())) ||
      (record.envelopeRevision !== undefined && (!Number.isSafeInteger(record.envelopeRevision) || record.envelopeRevision < 1)) ||
      !Number.isInteger(record.nextStepIndex) || record.nextStepIndex < 0 ||
      record.nextStepIndex > record.declaredStepIds.length ||
      JSON.stringify(record.completedStepIds) !== JSON.stringify(record.declaredStepIds.slice(0, record.nextStepIndex)) ||
      ((record.state === "agent-succeeded-awaiting-review" || record.state === "lead-engineer-accepted") &&
        (record.nextStepIndex !== record.declaredStepIds.length ||
         JSON.stringify(record.completedStepIds) !== JSON.stringify(record.declaredStepIds))) ||
      (record.state === "paused-at-checkpoint" &&
        (record.pausedAtCheckpoint === undefined || record.pausedAtCheckpoint !== record.nextStepIndex ||
         record.activeStepId !== undefined || record.failedStepId !== undefined || record.slotHeld !== true)) ||
      // Slot ownership is durable lifecycle state, not a best-effort scheduler hint.
      // Reject tampered records that could leak or over-allocate one of the three slots.
      ((record.state === "running" || record.state === "failed-awaiting-resolution") && record.slotHeld !== true) ||
      ((record.state === "queued" || record.state === "blocked" || record.state === "agent-succeeded-awaiting-review" ||
        record.state === "lead-engineer-accepted" || record.state === "reopened-ready-to-resume" || record.state === "cancelled") &&
        record.slotHeld === true) ||
      (record.state === "invalidated-dependency-review" &&
        (record.activeStepId !== undefined || record.failedStepId !== undefined) && record.slotHeld !== true) ||
      (record.state === "lead-engineer-accepted" && record.leadEngineer?.decision !== "accepted") ||
      (record.state === "reopened-ready-to-resume" && record.leadEngineer?.decision !== "resumed") ||
      (record.state === "cancelled" && record.leadEngineer?.decision !== "cancelled") ||
      (record.activeStepId !== undefined && record.activeStepId !== record.declaredStepIds[record.nextStepIndex]) ||
      (record.failedStepId !== undefined && record.failedStepId !== record.declaredStepIds[record.nextStepIndex]) ||
      (record.activeStepId !== undefined && record.failedStepId !== undefined) ||
      !Number.isInteger(record.revision) || record.revision < 1 ||
      !["queued","blocked","running","paused-at-checkpoint","agent-succeeded-awaiting-review","lead-engineer-accepted","failed-awaiting-resolution","reopened-ready-to-resume","invalidated-dependency-review","cancelled"].includes(record.state) ||
      !validTimestamp(record.updatedAt)) throw new Error("Durable assignment record failed schema validation.");
  return {
    ...record,
    declaredStepIds: Object.freeze([...record.declaredStepIds]),
    completedStepIds: Object.freeze([...record.completedStepIds])
  };
}

function canonicalizePlanValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizePlanValue);
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map(key => [key, canonicalizePlanValue(object[key])]));
  }
  return value;
}

function declaredStepIdsFingerprint(ids: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(ids)).digest("hex");
}

export function assignmentPlanFingerprint(task: { taskId: string; operation: string; args: Record<string, unknown> }): string {
  // Canonicalize object keys so harmless JSON property reordering does not look
  // like a plan change. Arrays remain ordered because step/dependency order matters.
  return createHash("sha256").update(JSON.stringify(canonicalizePlanValue(task))).digest("hex");
}

export function assertAssignmentEnvelopeIdentity(
  record: DurableAssignment,
  expected: { assignmentId: string; issueNumber: number; taskId: string; dependsOn: string[]; expectedWorkspaceRoot: string; envelopeRevision: number }
): void {
  if (record.assignmentId !== expected.assignmentId ||
      record.issueNumber !== expected.issueNumber ||
      record.taskId !== expected.taskId ||
      JSON.stringify(record.dependsOn) !== JSON.stringify(expected.dependsOn) ||
      record.expectedWorkspaceRoot !== expected.expectedWorkspaceRoot ||
      record.envelopeRevision !== expected.envelopeRevision) {
    throw new Error("Assignment identity, workspace binding, dependency metadata, or envelope revision changed; refusing to reuse its durable state.");
  }
}

/** Migrate schema-v1 state only when its checkpoint can be proven pristine.
 * Progressed legacy state is preserved as evidence but made non-executable. */
export function migrateLegacyDurableAssignment(value: unknown, declaredStepIds: readonly string[]): DurableAssignment {
  if (!value || typeof value !== "object" || (value as { schemaVersion?: unknown }).schemaVersion !== 1) {
    throw new Error("Only schema-v1 durable assignments can be migrated.");
  }
  const legacy = value as Record<string, any>;
  if (!Array.isArray(declaredStepIds) || declaredStepIds.length < 1 || declaredStepIds.length > 20 ||
      !declaredStepIds.every(id => typeof id === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(id)) ||
      new Set(declaredStepIds).size !== declaredStepIds.length) {
    throw new Error("Cannot migrate legacy assignment without a validated immutable step plan.");
  }
  const validLegacyId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(id);
  if (!Array.isArray(legacy.completedStepIds) || !legacy.completedStepIds.every(validLegacyId) ||
      new Set(legacy.completedStepIds).size !== legacy.completedStepIds.length ||
      !Number.isSafeInteger(legacy.nextStepIndex) || legacy.nextStepIndex < 0 ||
      (legacy.activeStepId !== undefined && !validLegacyId(legacy.activeStepId)) ||
      (legacy.failedStepId !== undefined && !validLegacyId(legacy.failedStepId)) ||
      (legacy.slotHeld !== undefined && typeof legacy.slotHeld !== "boolean")) {
    throw new Error("Legacy schema-v1 assignment contains invalid checkpoint or lifecycle evidence; refusing migration.");
  }
  const completed = [...legacy.completedStepIds] as string[];
  const nextIndex = legacy.nextStepIndex as number;
  const pristine = legacy.state === "queued" && nextIndex === 0 && completed.length === 0 &&
    legacy.activeStepId === undefined && legacy.failedStepId === undefined && legacy.pausedAtCheckpoint === undefined &&
    legacy.startedAt === undefined && legacy.lastDispatchedAt === undefined && legacy.slotHeld !== true;
  const common = {
    ...legacy, schemaVersion: 2, declaredStepIds: [...declaredStepIds],
    declaredStepIdsSha256: declaredStepIdsFingerprint(declaredStepIds),
    revision: Number.isSafeInteger(legacy.revision) && legacy.revision > 0 ? legacy.revision + 1 : 1,
    updatedAt: new Date().toISOString()
  };
  if (pristine) return validateDurableAssignment({ ...common, completedStepIds: [], nextStepIndex: 0 });
  const wasCompleted = legacy.state === "agent-succeeded-awaiting-review" || legacy.state === "lead-engineer-accepted";
  const wasCancelled = legacy.state === "cancelled";
  return validateDurableAssignment({
    ...common,
    state: wasCompleted ? "invalidated-dependency-review" : wasCancelled ? "cancelled" : "failed-awaiting-resolution",
    slotHeld: !wasCompleted && !wasCancelled,
    completedStepIds: [],
    nextStepIndex: 0,
    activeStepId: undefined,
    failedStepId: undefined,
    pausedAtCheckpoint: undefined,
    error: "Legacy schema-v1 assignment had progress but no immutable declared step plan. Automatic resume and acceptance are prohibited; inspect the preserved checkpoint evidence and create a new assignment if work must continue.",
    legacyUnverifiedCheckpoint: {
      completedStepIds: completed,
      nextStepIndex: nextIndex,
      ...(typeof legacy.activeStepId === "string" ? { activeStepId: legacy.activeStepId } : {}),
      ...(typeof legacy.failedStepId === "string" ? { failedStepId: legacy.failedStepId } : {})
    }
  });
}

export function makeDurableAssignment(input: { assignmentId: string; issueNumber: number; taskId: string; dependsOn: string[]; planSha256: string; declaredStepIds: readonly string[]; expectedWorkspaceRoot?: string; envelopeRevision?: number }): DurableAssignment {
  if (!Array.isArray(input.declaredStepIds) || input.declaredStepIds.length < 1 ||
      input.declaredStepIds.length > 20 || input.declaredStepIds.some(id => typeof id !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(id)) ||
      new Set(input.declaredStepIds).size !== input.declaredStepIds.length) {
    throw new Error("Durable assignment requires the validated immutable ordered step IDs.");
  }
  return validateDurableAssignment({
    schemaVersion: 2, ...input, declaredStepIds: [...input.declaredStepIds],
    declaredStepIdsSha256: declaredStepIdsFingerprint(input.declaredStepIds),
    state: "queued", revision: 1, updatedAt: new Date().toISOString(),
    completedStepIds: [], nextStepIndex: 0
  });
}

/** Bind an old, untouched queued record to its first observed immutable plan. */
export function bindAssignmentPlan(record: DurableAssignment, planSha256: string): DurableAssignment {
  if (!/^[a-f0-9]{64}$/.test(planSha256)) throw new Error("Invalid assignment plan fingerprint.");
  if (record.planSha256 !== undefined) {
    if (record.planSha256 !== planSha256) throw new Error("Assignment plan changed after its durable record was created; refusing to reuse its checkpoint.");
    return record;
  }
  if (record.state !== "queued" || record.nextStepIndex !== 0 || record.completedStepIds.length !== 0 || record.activeStepId !== undefined) {
    throw new Error("Legacy assignment has no plan fingerprint and has progressed; refusing to resume it because its original plan cannot be verified. Create a new assignment.");
  }
  return applyAssignmentTransition(record, { planSha256 });
}

/**
 * Central durable-state transition graph. State-preserving revisions are allowed;
 * every state-changing edge must be explicitly listed here.
 */
const ASSIGNMENT_TRANSITIONS: Readonly<Record<DurableAssignment["state"], ReadonlySet<DurableAssignment["state"]>>> = {
  queued: new Set(["queued", "running", "failed-awaiting-resolution", "invalidated-dependency-review"]),
  blocked: new Set(["blocked", "failed-awaiting-resolution", "invalidated-dependency-review"]),
  running: new Set(["running", "paused-at-checkpoint", "agent-succeeded-awaiting-review", "failed-awaiting-resolution", "invalidated-dependency-review"]),
  "paused-at-checkpoint": new Set(["paused-at-checkpoint", "failed-awaiting-resolution", "invalidated-dependency-review", "reopened-ready-to-resume", "cancelled"]),
  "agent-succeeded-awaiting-review": new Set(["agent-succeeded-awaiting-review", "lead-engineer-accepted", "invalidated-dependency-review"]),
  "lead-engineer-accepted": new Set(["lead-engineer-accepted", "invalidated-dependency-review"]),
  "failed-awaiting-resolution": new Set(["failed-awaiting-resolution", "invalidated-dependency-review", "reopened-ready-to-resume", "cancelled"]),
  "reopened-ready-to-resume": new Set(["reopened-ready-to-resume", "running", "failed-awaiting-resolution", "invalidated-dependency-review"]),
  "invalidated-dependency-review": new Set(["invalidated-dependency-review", "reopened-ready-to-resume", "cancelled"]),
  cancelled: new Set(["cancelled"])
};

export function isAllowedAssignmentTransition(from: DurableAssignment["state"], to: DurableAssignment["state"]): boolean {
  return ASSIGNMENT_TRANSITIONS[from].has(to);
}

function applyAssignmentTransition(record: DurableAssignment, patch: Partial<DurableAssignment>): DurableAssignment {
  const nextState = patch.state ?? record.state;
  if (!isAllowedAssignmentTransition(record.state, nextState)) {
    throw new Error(`Illegal assignment lifecycle transition: ${record.state} -> ${nextState}.`);
  }
  if ((nextState === "agent-succeeded-awaiting-review" || nextState === "lead-engineer-accepted") &&
      (record.nextStepIndex !== record.declaredStepIds.length ||
       JSON.stringify(record.completedStepIds) !== JSON.stringify(record.declaredStepIds))) {
    throw new Error("Assignment success requires every declared step to be durably checkpointed.");
  }
  return validateDurableAssignment({ ...record, ...patch, revision: record.revision + 1, updatedAt: new Date().toISOString() });
}

export function transitionAssignment(record: DurableAssignment, patch: Partial<DurableAssignment>): DurableAssignment {
  // Generic transitions may change lifecycle metadata only. Immutable assignment
  // identity, task-plan binding and checkpoint fields are excluded by default;
  // dedicated helpers below are the only mutation boundary for those fields.
  const mutableFields = new Set(["state", "slotHeld", "startedAt", "lastDispatchedAt", "error"]);
  if (Object.keys(patch).some(field => !mutableFields.has(field))) {
    throw new Error("Only lifecycle metadata may be changed by generic transitions; assignment identity, plan and checkpoint fields require dedicated operations.");
  }
  if (patch.state !== undefined && !isAllowedAssignmentTransition(record.state, patch.state)) {
    throw new Error(`Illegal assignment lifecycle transition: ${record.state} -> ${patch.state}.`);
  }
  if (patch.state !== undefined && patch.state !== record.state) {
    throw new Error(`Lifecycle state changes require a dedicated operation: ${record.state} -> ${patch.state}.`);
  }
  return applyAssignmentTransition(record, patch);
}

/** Dispatch queued or Lead-Engineer-reopened work into the running state. */
export function dispatchAssignment(record: DurableAssignment, dispatchedAt = new Date().toISOString()): DurableAssignment {
  if (record.state !== "queued" && record.state !== "reopened-ready-to-resume") {
    throw new Error("Only queued or explicitly reopened assignments may be dispatched.");
  }
  if (!Number.isFinite(Date.parse(dispatchedAt))) throw new Error("Dispatch timestamp must be valid.");
  return applyAssignmentTransition(record, {
    state: "running", slotHeld: true,
    startedAt: record.startedAt ?? dispatchedAt,
    lastDispatchedAt: dispatchedAt
  });
}

/** Record worker completion only after the entire immutable plan is checkpointed. */
export function markAssignmentSucceeded(record: DurableAssignment): DurableAssignment {
  if (record.state !== "running" || record.activeStepId !== undefined || record.failedStepId !== undefined ||
      record.nextStepIndex !== record.declaredStepIds.length ||
      JSON.stringify(record.completedStepIds) !== JSON.stringify(record.declaredStepIds)) {
    throw new Error("Worker success requires a running assignment with every declared step durably checkpointed and no step in flight.");
  }
  return applyAssignmentTransition(record, { state: "agent-succeeded-awaiting-review", slotHeld: false });
}

/** Invalidate through the dedicated integrity/dependency review boundary, never the generic transition API. */
export function invalidateAssignmentForReview(record: DurableAssignment, reason: string, leadEngineer?: DurableAssignment["leadEngineer"]): DurableAssignment {
  if (record.state === "cancelled" || record.state === "invalidated-dependency-review") return record;
  return applyAssignmentTransition(record, {
    state: "invalidated-dependency-review",
    slotHeld: record.state === "running" || record.state === "failed-awaiting-resolution" || record.slotHeld === true,
    // Preserve the in-flight step boundary when invalidation races with a worker.
    // The worker may still need to durably checkpoint a side effect that completed
    // before it observed the invalidation. The checkpoint helper preserves the
    // invalidated state and slot ownership; it cannot restore execution authority.
    activeStepId: record.state === "running" ? record.activeStepId : undefined,
    pausedAtCheckpoint: undefined,
    error: reason.slice(0, 3000),
    ...(leadEngineer ? { leadEngineer } : {})
  });
}

export function startAssignmentStep(record: DurableAssignment, stepId: string): DurableAssignment {
  if (record.state !== "running" || record.activeStepId !== undefined ||
      (record.failedStepId !== undefined && record.failedStepId !== stepId) ||
      record.declaredStepIds[record.nextStepIndex] !== stepId) {
    throw new Error("Active step must be the exact next declared step of a running assignment with no other step in flight.");
  }
  return applyAssignmentTransition(record, { slotHeld: true, activeStepId: stepId, failedStepId: undefined });
}

/** Pause only at the already-persisted completed-step prefix. */
export function pauseAssignmentAtCheckpoint(record: DurableAssignment, checkpoint: number): DurableAssignment {
  if (record.state !== "running" || record.activeStepId !== undefined ||
      record.failedStepId !== undefined || checkpoint < 1 ||
      checkpoint !== record.nextStepIndex ||
      record.completedStepIds.length !== checkpoint) {
    throw new Error("Assignment may pause only at its current durable checkpoint with no step in flight.");
  }
  return applyAssignmentTransition(record, {
    state: "paused-at-checkpoint", slotHeld: true, pausedAtCheckpoint: checkpoint
  });
}

export function failAssignmentStep(record: DurableAssignment, stepId: string, error: string): DurableAssignment {
  if (record.state !== "running" || record.declaredStepIds[record.nextStepIndex] !== stepId || record.activeStepId !== stepId) {
    throw new Error("Failed step must be the exact active declared step of a running assignment.");
  }
  return applyAssignmentTransition(record, {
    state: "failed-awaiting-resolution", slotHeld: true,
    activeStepId: undefined, failedStepId: stepId, error: error.slice(0, 3000)
  });
}

export function failAssignment(record: DurableAssignment, error: string): DurableAssignment {
  if (record.state !== "running" && record.state !== "reopened-ready-to-resume") {
    throw new Error("Only running assignments can be failed by the worker.");
  }
  return applyAssignmentTransition(record, {
    state: "failed-awaiting-resolution", slotHeld: true,
    ...(record.activeStepId ? { failedStepId: record.activeStepId } : {}),
    activeStepId: undefined, error: error.slice(0, 3000)
  });
}

/** Persist only the exact next step from the immutable validated task plan. */
export function checkpointAssignmentStep(record: DurableAssignment, stepId: string, nextStepIndex: number): DurableAssignment {
  if (record.state !== "running" && record.state !== "invalidated-dependency-review" &&
      record.state !== "failed-awaiting-resolution") {
    throw new Error(`Cannot checkpoint a step while assignment state is ${record.state}.`);
  }
  const matchingExecutionBoundary = record.activeStepId === stepId || record.failedStepId === stepId;
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(stepId) || !Number.isInteger(nextStepIndex) ||
      nextStepIndex !== record.nextStepIndex + 1 ||
      record.declaredStepIds[record.nextStepIndex] !== stepId || !matchingExecutionBoundary) {
    throw new Error("Assignment checkpoint must match the exact next declared step and its durable execution boundary.");
  }
  const completedStepIds = [...record.completedStepIds, stepId];
  const stopped = record.state === "invalidated-dependency-review" ||
    record.state === "failed-awaiting-resolution";
  return validateDurableAssignment({
    ...record,
    state: stopped ? record.state : "running",
    slotHeld: stopped ? record.slotHeld === true : true,
    activeStepId: undefined,
    failedStepId: undefined,
    nextStepIndex,
    completedStepIds,
    revision: record.revision + 1,
    updatedAt: new Date().toISOString()
  });
}

/** Fail closed when an assignment's issue identity or executable plan changes. */
export function markAssignmentIntegrityFailure(record: DurableAssignment, reason: string): DurableAssignment {
  if (record.state === "invalidated-dependency-review" || record.state === "cancelled") return record;
  const completed = record.state === "agent-succeeded-awaiting-review" || record.state === "lead-engineer-accepted";
  if (record.state === "queued" || record.state === "blocked" || record.state === "running" || record.state === "paused-at-checkpoint" || record.state === "reopened-ready-to-resume" ||
      record.state === "failed-awaiting-resolution" || completed) {
    if (record.state === "failed-awaiting-resolution" && record.error?.includes("integrity failure")) return record;
    return applyAssignmentTransition(record, {
      state: completed ? "invalidated-dependency-review" : "failed-awaiting-resolution",
      slotHeld: completed ? false : true,
      activeStepId: undefined,
      pausedAtCheckpoint: undefined,
      error: `Assignment integrity failure: ${reason}`.slice(0, 3000)
    });
  }
  throw new Error(reason);
}

export function applyLeadEngineerCommand(record: DurableAssignment, command: LeadEngineerCommand, actor: string): DurableAssignment {
  if (record.assignmentId !== command.assignmentId) throw new Error("Command assignment ID does not match the record.");
  if (command.action === "accept") {
    if (record.state !== "agent-succeeded-awaiting-review") throw new Error("Only agent-succeeded assignments can be accepted.");
    if (record.nextStepIndex !== record.declaredStepIds.length ||
        JSON.stringify(record.completedStepIds) !== JSON.stringify(record.declaredStepIds)) {
      throw new Error("Lead Engineer acceptance requires every declared assignment step to be durably checkpointed.");
    }
    return applyAssignmentTransition(record, { state: "lead-engineer-accepted", leadEngineer: { decision: "accepted", actor, at: new Date().toISOString() } });
  }
  if (command.action === "reject") {
    if (record.state === "invalidated-dependency-review" &&
        record.leadEngineer?.decision === "rejected" &&
        record.leadEngineer.actor === actor &&
        record.leadEngineer.reason === command.reason) {
      return record; // Idempotent replay after restart or partial dependent-state persistence.
    }
    if (record.state !== "agent-succeeded-awaiting-review" && record.state !== "lead-engineer-accepted") {
      throw new Error("Only completed assignments can be rejected.");
    }
    return invalidateAssignmentForReview(record, command.reason, { decision: "rejected", actor, reason: command.reason, at: new Date().toISOString() });
  }
  if (record.state !== "failed-awaiting-resolution" && record.state !== "invalidated-dependency-review" && record.state !== "paused-at-checkpoint") throw new Error("Resolve applies only to failed, paused, or invalidated assignments.");
  if (command.resolution === "cancel") return applyAssignmentTransition(record, { state: "cancelled", slotHeld: false, pausedAtCheckpoint: undefined, leadEngineer: { decision: "cancelled", actor, ...(command.reason ? { reason: command.reason } : {}), at: new Date().toISOString() } });
  if (record.legacyUnverifiedCheckpoint) {
    throw new Error("Legacy assignment progress has no verifiable original step plan; resumption is prohibited. Cancel this record and create a new assignment.");
  }
  return applyAssignmentTransition(record, { state: "reopened-ready-to-resume", slotHeld: false, pausedAtCheckpoint: undefined, leadEngineer: { decision: "resumed", actor, ...(command.reason ? { reason: command.reason } : {}), at: new Date().toISOString() } });
}

export function invalidateDurableDependents(records: readonly DurableAssignment[], rejectedId: string, actor?: string, reason?: string): DurableAssignment[] {
  const graph = records.map(r => ({ id: r.assignmentId, dependsOn: r.dependsOn, state: r.state === "cancelled" ? "invalidated-dependency-review" as const : r.state as AssignmentState }));
  const invalidated = new Set(invalidateDependents(graph, rejectedId).filter(r => r.state === "invalidated-dependency-review").map(r => r.id));
  return records.map(record => {
    if (!invalidated.has(record.assignmentId) || record.state === "invalidated-dependency-review" || record.state === "cancelled") return record;
    return invalidateAssignmentForReview(
      record,
      reason ?? `Dependency ${rejectedId} was rejected; Lead Engineer review required.`,
      record.assignmentId === rejectedId && actor
        ? { decision: "rejected", actor, ...(reason ? { reason } : {}), at: new Date().toISOString() }
        : undefined
    );
  });
}

export function countOccupiedSlots(records: readonly DurableAssignment[]): number {
  return records.filter(r => r.state === "running" || r.state === "paused-at-checkpoint" || r.state === "failed-awaiting-resolution" || (r.state === "invalidated-dependency-review" && r.slotHeld === true)).length;
}

export function validateAssignmentCollection(records: readonly DurableAssignment[]): void {
  const ids = new Set<string>();
  for (const record of records) {
    validateDurableAssignment(record);
    if (ids.has(record.assignmentId)) throw new Error(`Duplicate durable assignment ${record.assignmentId}.`);
    ids.add(record.assignmentId);
  }
  // Dependencies may temporarily be absent when an upstream issue's identity
  // or assignment ID has drifted. Preserve the record but fail closed at the
  // scheduler: that assignment stays blocked while independent work proceeds.
  validateDependencyGraph(
    records.map(r => ({ id: r.assignmentId, dependsOn: r.dependsOn, state: r.state === "cancelled" ? "queued" : r.state as AssignmentState })),
    { allowMissingDependencies: true }
  );
}

/**
 * Convert work that was persisted as running when a new agent process starts
 * into a held failure. Never replay an uncertain in-flight operation
 * automatically; preserve the completed-step checkpoint for explicit review.
 */
export function recoverInterruptedAssignment(record: DurableAssignment): DurableAssignment {
  if (record.state !== "running") return record;
  const interruptedStep = record.activeStepId;
  return applyAssignmentTransition(record, {
    state: "failed-awaiting-resolution",
    slotHeld: true,
    ...(interruptedStep ? { failedStepId: interruptedStep } : {}),
    activeStepId: undefined,
    error: interruptedStep
      ? `Agent restarted while step "${interruptedStep}" was in progress. Its side effects may be partial; inspect workspace state before issuing /mqaphi resolve <id> resume or cancel.`
      : "Agent restarted while this assignment was running. Inspect workspace effects, then issue /bridge resolve <id> resume or cancel."
  });
}

const ASSIGNMENT_LIFECYCLE_LABELS = new Set([
  "bridge-blocked", "bridge-running", "bridge-failed", "bridge-review",
  "bridge-complete", "bridge-invalidated"
]);

/**
 * A missing durable comment must not silently reset an assignment that has
 * already entered the lifecycle. Labels and the in-process cache are secondary
 * tamper/deletion indicators; if either exists, recovery fails closed.
 */
export function assertAssignmentCanInitialize(
  hasDurableRecord: boolean,
  hasCachedRecord: boolean,
  labels: readonly string[],
  hasProgressMarker = false
): void {
  if (hasDurableRecord) return;
  if (hasCachedRecord || hasProgressMarker || labels.some(label => ASSIGNMENT_LIFECYCLE_LABELS.has(label))) {
    throw new Error("Durable assignment state is missing despite an existing lifecycle marker; refusing to reinitialize and replay work.");
  }
}

/** Progress comments prove an assignment entered execution even if its state comment disappears. */
export function hasAssignmentProgressMarker(commentBodies: readonly string[]): boolean {
  const marker = /<!--\s*bridge-(?:started|assignment-started|step-started|step-result|result|assignment-report):/;
  return commentBodies.some(body => marker.test(body));
}
