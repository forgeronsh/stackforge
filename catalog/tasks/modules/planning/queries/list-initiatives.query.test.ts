import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { saveInitiative } from "../actions/save-initiative.action.ts";
import { listInitiatives } from "./list-initiatives.query.ts";

test("initiatives by target date; archived ones apart", async () => {
  const app = mount();
  await app.run(saveInitiative, { name: "Later" });
  const soon = await app.run(saveInitiative, { name: "Soon", targetDate: "2027-03-01" });
  const old = await app.run(saveInitiative, { name: "Old" });
  await app.run(saveInitiative, { initiativeId: old.id, archive: true });
  expect((await app.run(listInitiatives, {})).map((i) => i.name)).toEqual(["Soon", "Later"]);
  expect((await app.run(listInitiatives, { archived: true })).map((i) => i.name)).toEqual(["Old"]);
  expect(soon.status).toBe("planned");
});
