import { expect, test } from "vitest";

import { Cycle, type CycleRow, type CycleSettings } from "./cycle.entity.ts";

const settings: CycleSettings = {
  enabled: true,
  weeks: 2,
  startDay: 1,
  cooldownWeeks: 0,
  upcoming: 2,
};
const now = new Date("2027-01-06T10:00:00Z"); // a Wednesday
const any = undefined as unknown as CycleRow;
const day = (d: Date) => d.toISOString().slice(0, 10);

test("a first plan starts on the last Monday and keeps two cycles ahead", () => {
  const { complete, create } = Cycle.plan(any, [], settings, "UTC", now);
  expect(complete).toEqual([]);
  expect(create.map((c) => [c.number, day(c.startsAt), day(c.endsAt)])).toEqual([
    [1, "2027-01-04", "2027-01-18"],
    [2, "2027-01-18", "2027-02-01"],
    [3, "2027-02-01", "2027-02-15"],
  ]);
});

test("later, ended cycles complete and the next ones follow the last", () => {
  const first = Cycle.plan(any, [], settings, "UTC", now).create.map((c, i) =>
    Cycle.create({
      ...c,
      id: `cy_${i}`,
      teamId: "tm_1",
      name: null,
      description: "",
      completedAt: null,
    }),
  );
  const later = new Date("2027-01-20T10:00:00Z");
  const { complete, create } = Cycle.plan(any, first, settings, "UTC", later);
  expect(complete.map((c) => c.number)).toEqual([1]);
  expect(create.map((c) => [c.number, day(c.startsAt)])).toEqual([[4, "2027-02-15"]]);
});

test("cooldowns leave a gap; time zones put midnight where it belongs", () => {
  const rest = { ...settings, weeks: 1, cooldownWeeks: 1, upcoming: 1 };
  const { create } = Cycle.plan(any, [], rest, "Europe/Paris", now);
  expect(
    create.map((c) => [
      c.startsAt.toISOString(),
      c.endsAt.toISOString(),
      c.cooldownEndsAt.toISOString(),
    ]),
  ).toEqual([
    ["2027-01-03T23:00:00.000Z", "2027-01-10T23:00:00.000Z", "2027-01-17T23:00:00.000Z"],
    ["2027-01-17T23:00:00.000Z", "2027-01-24T23:00:00.000Z", "2027-01-31T23:00:00.000Z"],
  ]);
  expect(Cycle.plan(any, [], { ...settings, enabled: false }, "UTC", now).create).toEqual([]);
});

test("current, cooldown, label and completion", () => {
  const c = Cycle.create({
    id: "cy_1",
    teamId: "tm_1",
    number: 3,
    name: null,
    description: "",
    startsAt: new Date("2027-01-04T00:00:00Z"),
    endsAt: new Date("2027-01-11T00:00:00Z"),
    cooldownEndsAt: new Date("2027-01-18T00:00:00Z"),
    completedAt: null,
  });
  expect(Cycle.isCurrent(c, now)).toBe(true);
  expect(Cycle.inCooldown(c, new Date("2027-01-12T00:00:00Z"))).toBe(true);
  expect(Cycle.label(c)).toBe("Cycle 3");
  const done = Cycle.complete(c, now);
  expect(() => Cycle.edit(done, { name: "Holidays" })).toThrow(/completed/);
});
