import { expect, test } from "vitest";

import { bare, mount, people } from "../../../test-app.ts";
import { findApprovers } from "../queries/find-approvers.query.ts";
import { getSetup } from "../queries/get-setup.query.ts";
import { listTypes } from "../queries/list-types.query.ts";
import { saveSetup } from "./save-setup.action.ts";

test("nothing goes anywhere until someone holds Direction", async () => {
  const app = bare();
  expect((await app.run(listTypes, {})).ready).toBe(false);
  const { setup, teams, people: all } = await app.run(getSetup, {});
  expect([teams.length, all.length]).toEqual([7, 10]);
  const roles = { ...setup.roles, direction: { teamId: "direction", people: [] } };
  await app.run(saveSetup, { roles });
  expect((await app.run(listTypes, {})).ready).toBe(true);
  // A role nobody holds falls to Direction.
  const { approvers } = await app.as(people.lea).run(findApprovers, { type: "purchase" });
  expect(approvers).toMatchObject({ manager: ["camille", "ines"], it: ["camille", "ines"] });
});

test("the manager comes from the team, and only an admin tries for someone else", async () => {
  const app = await mount();
  const { approvers } = await app.run(findApprovers, { type: "purchase", person: "nina" });
  expect(approvers).toMatchObject({ manager: ["camille"], finance: ["sofia"], hr: ["nadia"] });
  await expect(
    app.as(people.lea).run(findApprovers, { type: "purchase", person: "nina" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(app.as(people.lea).run(getSetup, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(app.as(people.lea).run(saveSetup, { answerIn: "4h" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
