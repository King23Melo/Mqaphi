(() => {
  "use strict";
  const root = document.getElementById("app");
  const model = window.mqaphiOverview;
  if (!root || !model) return;

  const node = (tag, className, value) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = String(value);
    return element;
  };
  const section = (title, className) => {
    const element = node("section", className);
    const heading = node("h2", "", title);
    element.append(heading);
    return element;
  };
  const heading = node("header", "topbar");
  heading.append(node("div", "brand-mark", "M"), node("div", "brand-copy"));
  heading.querySelector(".brand-copy").append(node("h1", "", "Mqaphi"), node("p", "", "Engineering Command Centre"));
  const status = node("span", "snapshot-status", model.availability === "available" ? "Snapshot available" :
    model.availability === "unavailable" ? "Snapshot unavailable" : "Awaiting first snapshot");
  heading.append(status);
  root.append(heading);

  const intro = node("section", "intro");
  intro.append(node("h2", "", "Overview"), node("p", "muted", model.message));
  if (model.recordedAt) intro.append(node("p", "timestamp", "Last snapshot: " + new Date(model.recordedAt).toLocaleString()));
  root.append(intro);

  if (model.availability !== "available") {
    const notice = node("section", "notice", model.availability === "unavailable"
      ? "Operational data is unavailable. Counts and capacity are intentionally withheld."
      : "Mqaphi has not reported a dashboard snapshot yet.");
    notice.setAttribute("role", "status");
    root.append(notice);
    return;
  }

  const summary = section("Assignment inventory", "summary-section");
  summary.append(node("p", "notice", model.dataQuality ?? "Aggregate totals are withheld because snapshot completeness is not proven."));
  summary.append(node("p", "muted", "State cards below show records present in the latest snapshot; they are not guaranteed to be a complete mailbox inventory."));
  root.append(summary);

  const context = section("Workspace context", "context-section");
  const details = node("dl", "context-grid");
  for (const [label, value] of [["Workspace", model.workspace ?? "Not available"],["Branch", model.branch ?? "Not available"],["Execution slots", "Withheld — inventory completeness unproven"],["Isolation", model.isolation ?? "Not reported"]]) {
    details.append(node("dt", "", label), node("dd", "", value));
  }
  context.append(details);
  root.append(context);

  const workflow = section("Assignment workflow", "workflow-section");
  const columns = node("div", "workflow-grid");
  for (const [key, label] of [["queued","Queued"],["running","Running"],["blocked","Blocked"],["awaiting-review","Awaiting review"],["completed","Completed"],["cancelled","Cancelled"],["unclassified","Unclassified"]]) {
    const column = node("section", "workflow-column");
    column.append(node("h3", "", label));
    for (const item of model.assignments.filter(row => row.column === key)) {
      const card = node("article", "assignment-card");
      card.append(node("h4", "", item.assignmentId), node("p", "assignment-meta", "Issue #" + item.issueNumber + " · " + item.state));
      card.append(node("p", "assignment-meta", item.steps));
      card.append(node("p", "assignment-meta", "Execution slot: " + (item.slotHeld ? "held" : "not held")));
      if (item.dependencies.length) card.append(node("p", "assignment-detail", "Dependencies: " + item.dependencies.join(", ")));
      if (item.failedStepId) card.append(node("p", "warning", "Failed step: " + item.failedStepId));
      if (item.blocker) card.append(node("p", "warning", "Blocker: " + item.blocker));
      if (item.classificationNote) card.append(node("p", "warning", item.classificationNote));
      column.append(card);
    }
    if (!model.assignments.some(row => row.column === key)) column.append(node("p", "empty-state", "No reported records in this state."));
    columns.append(column);
  }
  workflow.append(columns);
  root.append(workflow);

  const blockers = section("Blockers and qualification", "blockers-section");
  if (model.blockers.length) {
    const list = node("ul", "blocker-list");
    for (const item of model.blockers) list.append(node("li", "", item));
    blockers.append(list);
  } else blockers.append(node("p", "muted", "No blockers were reported in this snapshot."));
  root.append(blockers);

  root.append(node("p", "footer-note", "Read-only view · The technical Mqaphi tree remains available in Explorer. This overview does not control assignment execution or slot ownership."));
})();