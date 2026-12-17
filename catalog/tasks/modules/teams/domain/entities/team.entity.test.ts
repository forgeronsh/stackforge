import { expect, test } from "vitest";

import { Team, type TeamRow } from "./team.entity.ts";

const team = (values: Partial<TeamRow> = {}): TeamRow =>
  Team.create({
    id: "tm_1",
    key: "ops",
    name: "Operations",
    description: "",
    color: "#c8371e",
    private: false,
    memberIds: ["p_ada"],
    leadId: null,
    defaultStatusId: "st_backlog",
    settings: {},
    archivedAt: null,
    ...values,
  });

test("a new team gets the default settings", () => {
  expect(team()).toMatchObject({
    key: "OPS",
    settings: {
      timezone: "Europe/Paris",
      triage: { enabled: true },
      cycles: {
        enabled: false,
        weeks: 2,
        startDay: 1,
        cooldownWeeks: 0,
        upcoming: 3,
        autoAdd: true,
      },
      estimates: { scale: "fibonacci", allowZero: false },
      autoCloseMonths: null,
      autoArchiveMonths: 6,
    },
  });
});

test("editing settings merges one group at a time", () => {
  const edited = Team.edit(team(), {
    name: "Ops",
    settings: { cycles: { enabled: true, weeks: 1 } },
  });
  expect(edited.name).toBe("Ops");
  expect(edited.settings.cycles).toMatchObject({ enabled: true, weeks: 1, upcoming: 3 });
  expect(edited.settings.triage.enabled).toBe(true);
  expect(() => Team.edit(team(), { settings: { cycles: { weeks: 9 } } })).toThrow(
    /less than or equal|too_big|<=/,
  );
});

test("the lead is a member, and leaves the lead role when leaving", () => {
  expect(() => Team.edit(team(), { leadId: "p_bob" })).toThrow(/member/);
  const led = Team.edit(Team.join(team(), "p_bob"), { leadId: "p_bob" });
  expect(led.leadId).toBe("p_bob");
  expect(Team.join(led, "p_bob").memberIds).toEqual(["p_ada", "p_bob"]);
  expect(Team.leave(led, "p_bob")).toMatchObject({ memberIds: ["p_ada"], leadId: null });
});

test("an archived team does not change until restored", () => {
  const archived = Team.archive(team(), new Date("2027-01-01T00:00:00Z"));
  expect(() => Team.edit(archived, { name: "Ops" })).toThrow(/Restore/);
  expect(Team.restore(archived).archivedAt).toBeNull();
});
