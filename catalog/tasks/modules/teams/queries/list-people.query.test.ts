import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listPeople } from "./list-people.query.ts";

test("someone without a name yet comes last, never as an id", async () => {
  const got = await mount().run(listPeople, { ids: ["p_new"] });
  expect(got.at(-1)).toEqual({ id: "p_new", name: null, avatar: null });
});

test("people by name, with the ids asked for", async () => {
  const got = await mount().run(listPeople, { ids: ["p_bob"] });
  expect(got.map((p) => p.name)).toEqual(["Ada Martin", "Bob Petit"]);
});
