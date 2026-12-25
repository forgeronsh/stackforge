import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { changePerson } from "./change-person.action.ts";
import { startDay } from "../jobs/start-day.job.ts";
import { listChanges } from "../queries/list-changes.query.ts";
import { managerOf } from "../queries/manager-of.query.ts";
import { overview } from "../queries/overview.query.ts";

test("a change of today is written at once", async () => {
  const { as, ids } = await company();
  const change = {
    personId: ids.tom,
    field: "managerId",
    to: ids.camille,
    on: "2027-01-01",
  } as const;
  const done = await as.julie.run(changePerson, change);
  expect(done).toMatchObject({ state: "applied", fromLabel: "Lea Martin", toLabel: "Camille Roy" });
  expect(await as.tom.run(managerOf, { person: "tom" })).toEqual({ managers: ["camille"] });
});

test("a change to come waits for its night", async () => {
  const { app, as, ids } = await company();
  await as.julie.run(changePerson, {
    personId: ids.tom,
    field: "title",
    to: "Support lead",
    on: "2027-01-04",
  });
  const title = async () =>
    (await as.lea.run(overview, {})).people.find((p) => p.id === ids.tom)?.title;
  await app.runJob(startDay);
  expect(await title()).toBe("Customer support");
  expect(await as.tom.run(listChanges, {})).toHaveLength(1);
  await app.clock.advance("4 days");
  expect(await title()).toBe("Support lead");
  expect(await as.tom.run(listChanges, {})).toHaveLength(0);
  expect(await as.tom.run(listChanges, { personId: ids.tom })).toHaveLength(1);
});

test("nobody is above themselves, and the past is not rewritten", async () => {
  const { as, ids } = await company();
  const loop = {
    personId: ids.camille,
    field: "managerId",
    to: ids.tom,
    on: "2027-01-01",
  } as const;
  await expect(as.julie.run(changePerson, loop)).rejects.toMatchObject({ code: "CONFLICT" });
  const past = { personId: ids.tom, field: "title", to: "Chief", on: "2026-12-31" } as const;
  await expect(as.julie.run(changePerson, past)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(as.lea.run(changePerson, past)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("a planned change shows to the person, those above and HR only", async () => {
  const { as, ids } = await company();
  await as.julie.run(changePerson, {
    personId: ids.lea,
    field: "contract",
    to: "officer",
    on: "2027-02-01",
  });
  expect(await as.lea.run(listChanges, {})).toHaveLength(1);
  expect(await as.camille.run(listChanges, {})).toHaveLength(1);
  expect(await as.tom.run(listChanges, {})).toHaveLength(0);
});
