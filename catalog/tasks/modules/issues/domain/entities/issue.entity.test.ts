import { expect, test } from "vitest";

import { Issue, type IssueRow } from "./issue.entity.ts";

const now = new Date("2027-01-04T09:00:00Z");
const issue = (values: Partial<IssueRow> = {}): IssueRow =>
  Issue.create({
    id: "is_1",
    teamId: "tm_1",
    number: 142,
    key: "OPS-142",
    title: "Label printer jams on thick boxes",
    description: "",
    priority: 0,
    estimate: null,
    assigneeId: null,
    labelIds: [],
    dueDate: null,
    parentId: null,
    projectId: null,
    milestoneId: null,
    cycleId: null,
    links: [],
    statusId: "st_backlog",
    family: "backlog",
    creatorId: "p_ada",
    subscriberIds: ["p_ada"],
    sortOrder: 1024,
    source: null,
    sla: null,
    duplicateOfId: null,
    snoozedUntil: null,
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    archivedAt: null,
    trashedAt: null,
    ...values,
  });

test("editing keeps the rest, drops repeated labels and refuses a trashed issue", () => {
  const edited = Issue.edit(issue(), { priority: 1, labelIds: ["lb_1", "lb_1"] });
  expect(edited).toMatchObject({ priority: 1, labelIds: ["lb_1"], title: issue().title });
  expect(() => Issue.edit(issue({ trashedAt: now }), { priority: 1 })).toThrow(/Restore/);
  expect(() => Issue.edit(issue(), { parentId: "is_1" })).toThrow(/own parent/);
});

test("a due date replaces the SLA", () => {
  const sla = {
    startedAt: now,
    breachesAt: now,
    kind: "hours" as const,
    outcome: null,
    notifiedAt: null,
  };
  expect(Issue.edit(issue({ sla }), { dueDate: "2027-01-10" }).sla).toBeNull();
});

test("statuses move the timestamps of their family", () => {
  const started = Issue.setStatus(issue(), { id: "st_progress", family: "started" }, now);
  expect(started).toMatchObject({ family: "started", startedAt: now, completedAt: null });
  const later = new Date("2027-01-05T09:00:00Z");
  const done = Issue.setStatus(started, { id: "st_done", family: "completed" }, later);
  expect(done).toMatchObject({ startedAt: now, completedAt: later, canceledAt: null });
  expect(Issue.isClosed(done)).toBe(true);
  const back = Issue.setStatus(done, { id: "st_todo", family: "unstarted" }, later);
  expect(back).toMatchObject({ startedAt: null, completedAt: null });
  expect(Issue.setStatus(back, { id: "st_todo", family: "unstarted" }, now)).toBe(back);
});

test("closing settles the SLA on time or late, reopening clears the outcome", () => {
  const sla = {
    startedAt: now,
    breachesAt: new Date("2027-01-05T09:00:00Z"),
    kind: "hours" as const,
    outcome: null,
    notifiedAt: null,
  };
  const onTime = Issue.setStatus(issue({ sla }), { id: "st_done", family: "completed" }, now);
  expect(onTime.sla?.outcome).toBe("achieved");
  const late = Issue.setStatus(
    issue({ sla }),
    { id: "st_done", family: "completed" },
    new Date("2027-01-06T09:00:00Z"),
  );
  expect(late.sla?.outcome).toBe("failed");
  expect(
    Issue.setStatus(late, { id: "st_todo", family: "unstarted" }, now).sla?.outcome,
  ).toBeNull();
});

test("subscribing twice changes nothing; diff lists the tracked fields that moved", () => {
  expect(Issue.subscribe(issue(), "p_ada").subscriberIds).toEqual(["p_ada"]);
  expect(Issue.subscribe(issue(), "p_bob").subscriberIds).toEqual(["p_ada", "p_bob"]);
  expect(Issue.subscribe(issue(), "p_ada", false).subscriberIds).toEqual([]);
  const after = Issue.edit(issue(), { priority: 2, assigneeId: "p_bob" });
  expect(Issue.diff(issue(), after)).toEqual([
    { field: "priority", from: 0, to: 2 },
    { field: "assigneeId", from: null, to: "p_bob" },
  ]);
});

test("archive and trash, then back", () => {
  expect(Issue.unarchive(Issue.archive(issue(), now)).archivedAt).toBeNull();
  expect(Issue.untrash(Issue.trash(issue(), now)).trashedAt).toBeNull();
});
