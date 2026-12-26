import { expect, test } from "vitest";

import { mount, people, sent, type Above } from "../../../test-app.ts";
import { getRequest } from "../../requests/queries/get-request.query.ts";
import { findApprovers } from "../queries/find-approvers.query.ts";

const managerWith = async (above?: Above) => {
  const app = await mount(undefined, above);
  const found = await app.as(people.lea).run(findApprovers, { type: "purchase" });
  return found.approvers.manager;
};

test("the nearest manager People gives is asked", async () => {
  expect(await managerWith({ lea: ["thomas", "camille"] })).toEqual(["thomas"]);
  // One who left the Organization is passed over.
  expect(await managerWith({ lea: ["gone", "camille"] })).toEqual(["camille"]);
});

test("without an answer of People, the manager of the team is", async () => {
  expect(await managerWith()).toEqual(["ines"]);
  expect(await managerWith({})).toEqual(["ines"]);
  expect(await managerWith({ lea: [] })).toEqual(["ines"]);
});

test("a request goes to the manager of People", async () => {
  const app = await mount(undefined, { lea: ["thomas"] });
  const { id } = await sent(app);
  const { request } = await app.as(people.lea).run(getRequest, { id });
  expect(request.waitingIds).toEqual(["thomas"]);
});
