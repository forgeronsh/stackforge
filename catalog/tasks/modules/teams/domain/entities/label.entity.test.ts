import { expect, test } from "vitest";

import { Label, type LabelRow } from "./label.entity.ts";

const label = (values: Partial<LabelRow> = {}): LabelRow =>
  Label.create({
    id: "lb_1",
    teamId: "tm_1",
    name: "Bug",
    color: "#eb5757",
    description: "",
    isGroup: false,
    parentId: null,
    archivedAt: null,
    ...values,
  });

test("a label fits in a group of its team or of the whole app", () => {
  const group = label({ id: "lb_g", name: "Type", isGroup: true });
  expect(Label.fitsIn(label(), group)).toBe(true);
  expect(Label.fitsIn(label(), { ...group, teamId: null })).toBe(true);
  expect(Label.fitsIn(label(), { ...group, teamId: "tm_2" })).toBe(false);
  expect(Label.fitsIn(label(), label({ id: "lb_2" }))).toBe(false);
  expect(Label.fitsIn(group, group)).toBe(false);
});

test("an archived label does not change until restored", () => {
  const archived = Label.archive(label(), new Date("2027-01-01T00:00:00Z"));
  expect(() => Label.edit(archived, { name: "Bugs" })).toThrow(/Restore/);
  expect(Label.edit(Label.restore(archived), { name: "Bugs" }).name).toBe("Bugs");
});
