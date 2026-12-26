import { expect, test } from "vitest";

import { mount, people } from "../../../test-app.ts";
import { listTypes } from "../queries/list-types.query.ts";
import { saveType } from "./save-type.action.ts";

test("a changed default takes the place of the default", async () => {
  const app = await mount();
  const before = (await app.run(listTypes, {})).types;
  await app.run(saveType, { id: "badge", name: "Badges", ownerId: "ines" });
  const { types } = await app.run(listTypes, {});
  expect(types).toHaveLength(before.length);
  expect(types.find((t) => t.id === "badge")).toMatchObject({ name: "Badges", ownerId: "ines" });
});

test("a member changes nothing, an impossible flow is refused", async () => {
  const app = await mount();
  await expect(
    app.as(people.lea).run(saveType, { id: "badge", name: "Mine" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const when = { field: "amount" as const, op: "over" as const, value: 10 };
  await expect(
    app.run(saveType, { id: "badge", rules: [{ id: "a", who: "office", when, mode: "one" }] }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
