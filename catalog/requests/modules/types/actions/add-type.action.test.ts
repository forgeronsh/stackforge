import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listTypes } from "../queries/list-types.query.ts";
import { addType } from "./add-type.action.ts";

test("starts from another type, closed, with letters of its own", async () => {
  const app = await mount();
  const car = await app.run(addType, { name: "Purchase of a car", from: "purchase" });
  expect(car).toMatchObject({ code: "PURA", live: false, ownerId: "camille", icon: "shopping" });
  expect(car.rules).toHaveLength(3);
  const { types } = await app.run(listTypes, { closed: true });
  expect(types.at(-1)!.id).toBe(car.id);
});
