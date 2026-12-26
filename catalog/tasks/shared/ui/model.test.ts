import { expect, test } from "vitest";

import {
  dayIn,
  arrange,
  group,
  myDay,
  narrow,
  overlay,
  timeLeft,
  toFilter,
  twinOf,
  type IssueLike,
  type StatusLike,
} from "./model.ts";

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

test("the values ticked narrow a list, any value of a field and every field", () => {
  const all = [
    issue("a", { assigneeId: "me", labelIds: ["l"] }),
    issue("b", { family: "backlog", priority: 1 }),
    issue("c", { family: "completed", statusId: "done" }),
  ];
  const ids = (values: Record<string, string[]>) =>
    narrow(all, toFilter(values), statuses).map((i) => i.id);
  expect(ids({})).toEqual(["a", "b", "c"]);
  expect(ids({ assigneeIds: ["none"] })).toEqual(["b", "c"]);
  expect(ids({ assigneeIds: ["none"], priorities: ["1"] })).toEqual(["b"]);
  expect(ids({ labelIds: ["l"] })).toEqual(["a"]);
  expect(ids({ statusNames: ["Done"] })).toEqual(["c"]);
});

test("a day puts what is late or urgent first and what waits for others apart", () => {
  const mine = (id: string, more: Partial<IssueLike> & { completedAt?: string }) => ({
    ...issue(id, more),
    completedAt: more.completedAt ?? null,
  });
  const got = myDay(
    [
      mine("later", { family: "backlog" }),
      mine("late", { dueDate: "2027-01-02" }),
      mine("doing", { family: "started" }),
      mine("urgent", { priority: 1, dueDate: "2027-02-01" }),
      mine("blocked", { priority: 1 }),
      mine("done", { family: "completed", completedAt: "2027-01-09T10:00:00.000Z" }),
      mine("old", { family: "completed", completedAt: "2026-12-01T10:00:00.000Z" }),
    ],
    { waiting: new Set(["blocked"]), now: "2027-01-10T09:00:00.000Z", closed: true },
  );
  expect(got.map((p) => [p.label, p.issues.map((i) => i.id)])).toEqual([
    ["Needs you now", ["late", "urgent"]],
    ["In progress", ["doing"]],
    ["Up next", ["later"]],
    ["Waiting for someone", ["blocked"]],
    ["Done this week", ["done"]],
  ]);
});

test("changes under way draw over the issues, the latest winning, and undoing shows them again", () => {
  const all = [issue("a"), issue("b")];
  const hide = { token: 1, ids: ["a"], change: { hidden: true } };
  expect(overlay(all, [hide]).map((i) => i.id)).toEqual(["b"]);
  expect(overlay(all, [hide, { token: 2, ids: ["a"], change: { hidden: false } }])).toHaveLength(2);
  expect(overlay(all, [{ token: 3, ids: ["b"], change: { priority: 2 } }])[1]?.priority).toBe(2);
});

test("an open issue with two long words in common looks like the same one", () => {
  const all = [
    issue("p", { title: "Label printer jammed at gate 3" }),
    issue("q", { title: "Printer label ribbon", family: "completed" }),
  ];
  expect(twinOf("The label printer is stuck", all)?.id).toBe("p");
  expect(twinOf("Printer paper to order", all)).toBeNull();
  expect(twinOf("New", all)).toBeNull();
  expect(twinOf("Label printer jammed at gate 3", all, "p")).toBeNull();
});

test("the time left warns in the last four hours and counts what is late", () => {
  const now = Date.parse("2027-01-10T09:00:00.000Z");
  const at = (breachesAt: string) => timeLeft({ breachesAt, outcome: null }, now);
  expect(at("2027-01-10T19:00:00.000Z")).toEqual({ text: "10 h left", late: false, soon: false });
  expect(at("2027-01-10T09:40:00.000Z")).toEqual({ text: "40 min left", late: false, soon: true });
  expect(at("2027-01-07T09:00:00.000Z")).toEqual({ text: "3 days late", late: true, soon: false });
  expect(timeLeft({ breachesAt: "2027-01-07T09:00:00.000Z", outcome: "achieved" }, now)).toBeNull();
});

test("by priority, urgent first and none last", () => {
  const got = arrange(
    [issue("none"), issue("low", { priority: 4 }), issue("urgent", { priority: 1 })],
    "priority",
  );
  expect(got.map((i) => i.id)).toEqual(["urgent", "low", "none"]);
});

test("a cycle that starts at midnight in Paris starts that day, not the day before", () => {
  expect(dayIn("2026-12-20T23:00:00.000Z", "Europe/Paris")).toBe("2026-12-21");
  expect(dayIn("2026-12-20T23:00:00.000Z", "UTC")).toBe("2026-12-20");
});
