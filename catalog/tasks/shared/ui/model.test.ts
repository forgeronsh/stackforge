import { expect, test } from "vitest";

import { arrange, group, narrow, NO_FILTER, type IssueLike, type StatusLike } from "./model.ts";

const issue = (id: string, more: Partial<IssueLike> = {}): IssueLike => ({
  id,
  key: id,
  title: id,
  teamId: "t",
  family: "unstarted",
  statusId: "todo",
  priority: 0,
  assigneeId: null,
  dueDate: null,
  labelIds: [],
  projectId: null,
  cycleId: null,
  estimate: null,
  parentId: null,
  sortOrder: 0,
  ...more,
});
const statuses: StatusLike[] = [
  { id: "todo", teamId: "t", name: "Todo", family: "unstarted" },
  { id: "todo2", teamId: "u", name: "Todo", family: "unstarted" },
  { id: "doing", teamId: "t", name: "In progress", family: "started" },
  { id: "done", teamId: "t", name: "Done", family: "completed" },
];
const names = { statuses, person: (id: string) => id, projects: [] };

test("statuses of two teams with one name make one group, work in hand first", () => {
  const got = group(
    [
      issue("a"),
      issue("b", { statusId: "todo2", teamId: "u" }),
      issue("c", { statusId: "doing", family: "started" }),
    ],
    "status",
    names,
  );
  expect(got.map((g) => [g.label, g.issues.map((i) => i.id)])).toEqual([
    ["In progress", ["c"]],
    ["Todo", ["a", "b"]],
  ]);
});

test("tabs, filters and hidden closed issues narrow a list", () => {
  const all = [
    issue("a", { assigneeId: "me", labelIds: ["l"] }),
    issue("b", { family: "backlog", priority: 1 }),
    issue("c", { family: "completed", statusId: "done" }),
  ];
  const ids = (o: Parameters<typeof narrow>[1]) => narrow(all, o).map((i) => i.id);
  expect(ids({ tab: "active" })).toEqual(["a"]);
  expect(ids({ tab: "backlog" })).toEqual(["b"]);
  expect(ids({ completed: false })).toEqual(["a", "b"]);
  expect(ids({ filter: { ...NO_FILTER, assigneeIds: ["none"] } })).toEqual(["b", "c"]);
  expect(ids({ filter: { ...NO_FILTER, labelIds: ["l"] } })).toEqual(["a"]);
  expect(ids({ statuses, filter: { ...NO_FILTER, statusNames: ["Done"] } })).toEqual(["c"]);
});

test("by priority, urgent first and none last", () => {
  const got = arrange(
    [issue("none"), issue("low", { priority: 4 }), issue("urgent", { priority: 1 })],
    "priority",
  );
  expect(got.map((i) => i.id)).toEqual(["urgent", "low", "none"]);
});
