import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildDashboardOverviewModel } from "../src/dashboard-overview.js";
import type { DashboardSnapshot } from "../src/dashboard.js";

const base: DashboardSnapshot = {
  type: "dashboard_snapshot",
  recordedAt: "2026-12-25T12:00:00.000Z",
  availability: "available",
  workspaceRoot: "C:/Mqaphi-Test-Workspace",
  gitBranch: "qualification",
  workspaceFilesChanged: [],
  maxSlots: 3,
  occupiedSlots: 1,
  pendingApprovals: 0,
  assignments: []
};

function assignment(state: string, overrides: Partial<DashboardSnapshot["assignments"][number]> = {}): DashboardSnapshot["assignments"][number] {
  return {
    assignmentId: "assignment-" + state,
    issueNumber: 91,
    state,
    checkpoint: 1,
    totalSteps: 2,
    completedStepIds: [],
    dependsOn: [],
    slotHeld: false,
    validationStepIds: [],
    ...overrides
  };
}

test("no snapshot is waiting, not green or zero", () => {
  const model = buildDashboardOverviewModel();
  assert.equal(model.availability, "waiting");
  assert.equal(model.counts, undefined);
  assert.equal(model.slots, undefined);
});

test("unavailable snapshot withholds counts and capacity", () => {
  const model = buildDashboardOverviewModel({ ...base, availability: "unavailable", unavailableReason: "durable-state-unavailable", maxSlots: null, occupiedSlots: null, pendingApprovals: null });
  assert.equal(model.availability, "unavailable");
  assert.equal(model.counts, undefined);
  assert.equal(model.slots, undefined);
  assert.equal(model.assignments.length, 0);
});

test("available snapshot does not imply complete inventory or valid aggregate totals", () => {
  const model = buildDashboardOverviewModel(base);
  assert.equal(model.availability, "available");
  assert.equal(model.counts, undefined);
  assert.equal(model.slots, undefined);
  assert.match(model.dataQuality ?? "", /Aggregate totals and slot capacity are withheld/);
});

test("allow-listed states map explicitly and unknown states remain unclassified", () => {
  const states = ["queued", "running", "blocked", "paused-at-checkpoint", "agent-succeeded-awaiting-review", "failed-awaiting-resolution", "invalidated-dependency-review", "lead-engineer-accepted", "cancelled", "reopened-ready-to-resume", "planned", "failed", "awaiting-review", "rejected", "reopened", "accepted", "future-state"];
  const model = buildDashboardOverviewModel({ ...base, assignments: states.map(state => assignment(state)) });
  assert.deepEqual(model.assignments.map(item => item.column), ["queued", "running", "blocked", "blocked", "awaiting-review", "blocked", "blocked", "completed", "cancelled", "queued", "unclassified", "unclassified", "unclassified", "unclassified", "unclassified", "unclassified", "unclassified"]);
  assert.equal(model.counts, undefined);
  assert.equal(model.assignments[8]?.state, "cancelled");
  assert.equal(model.assignments[8]?.column, "cancelled");
  assert.match(model.assignments[10]?.classificationNote ?? "", /not a proven equivalent/);
});

test("steps are labelled as steps and no percentage is produced", () => {
  const model = buildDashboardOverviewModel({ ...base, assignments: [assignment("running")] });
  assert.equal(model.assignments[0]?.steps, "1/2 steps");
  assert.equal("percentage" in (model.assignments[0] ?? {}), false);
});

test("dependency blockers and held failures remain visible", () => {
  const model = buildDashboardOverviewModel({ ...base, assignments: [
    assignment("failed-awaiting-resolution", { slotHeld: true, failedStepId: "deploy", error: "uncertain effect" }),
    assignment("queued", { assignmentId: "dependent", dependsOn: ["assignment-failed-awaiting-resolution"] })
  ] });
  assert.equal(model.assignments[0]?.slotHeld, true);
  assert.equal(model.assignments[0]?.failedStepId, "deploy");
  assert.match(model.assignments[1]?.blocker ?? "", /Waiting for prerequisite/);
});

test("capacity and aggregate totals remain withheld; null workspace and branch remain absent", () => {
  const model = buildDashboardOverviewModel({ ...base, occupiedSlots: 4, maxSlots: 3, workspaceRoot: null, gitBranch: null });
  assert.equal(model.slots, undefined);
  assert.equal(model.counts, undefined);
  assert.equal(model.workspace, undefined);
  assert.equal(model.branch, undefined);
});

test("isolation blockers are shown without inventing component health", () => {
  const model = buildDashboardOverviewModel({ ...base, isolation: { state: "blocked", enabled: false, executionAvailable: false, blockers: [{ gate: "filesystem", reason: "not qualified" }] } });
  assert.deepEqual(model.blockers, ["filesystem: not qualified"]);
  assert.equal(model.isolation, "blocked · execution unavailable");
});

test("webview source includes a focus-indicator stylesheet rule, reduced motion, and responsive reflow", async () => {
  const cssPath = fileURLToPath(new URL("../media/dashboard-overview.css", import.meta.url));
  const jsPath = fileURLToPath(new URL("../media/dashboard-overview.js", import.meta.url));
  const presenterPath = fileURLToPath(new URL("../src/dashboard-overview.ts", import.meta.url));
  const [css, js, presenter] = await Promise.all([readFile(cssPath, "utf8"), readFile(jsPath, "utf8"), readFile(presenterPath, "utf8")]);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /@media \(max-width:\s*520px\)/);
  assert.match(js, /createElement/);
  assert.match(js, /textContent/);
  assert.match(presenter, /aria-live/);
  assert.match(js, /<h1|node\("h1"/);
  assert.match(js, /<h2|node\("h2"/);
  assert.match(js, /Snapshot unavailable/);
  assert.match(js, /classificationNote/);
  assert.match(js, /role", "status"/);
  assert.doesNotMatch(js, /innerHTML/);
});
