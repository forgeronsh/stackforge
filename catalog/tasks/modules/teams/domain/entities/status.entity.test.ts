import { expect, test } from "vitest";

import { DEFAULT_WORKFLOW, Status, type StatusRow } from "./status.entity.ts";

const status = (values: Partial<StatusRow> = {}): StatusRow =>
  Status.create({
    id: "st_1",
    teamId: "tm_1",
    name: "Todo",
    color: "#e2e2e2",
    description: "",
    family: "unstarted",
    position: 0,
    ...values,
  });

test("the default workflow has every family", () => {
  expect(new Set(DEFAULT_WORKFLOW.map((s) => s.family))).toEqual(
    new Set(["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"]),
  );
});

test("closed families and default candidates", () => {
  expect(Status.isClosed(status({ family: "completed" }))).toBe(true);
  expect(Status.isClosed(status({ family: "started" }))).toBe(false);
  expect(Status.canBeDefault(status({ family: "backlog" }))).toBe(true);
  expect(Status.canBeDefault(status({ family: "triage" }))).toBe(false);
});

test("sorting goes by family, then position", () => {
  const done = status({ id: "a", family: "completed", position: 0 });
  const review = status({ id: "b", family: "started", position: 1 });
  const progress = status({ id: "c", family: "started", position: 0 });
  expect(Status.sort(done, [done, review, progress]).map((s) => s.id)).toEqual(["c", "b", "a"]);
});

test("the duplicate status keeps its name", () => {
  const duplicate = status({ name: "Duplicate", family: "duplicate" });
  expect(() => Status.edit(duplicate, { name: "Same" })).toThrow(/keeps its name/);
  expect(Status.edit(duplicate, { color: "#000000" }).color).toBe("#000000");
});
