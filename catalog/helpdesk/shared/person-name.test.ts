import { expect, test } from "vitest";

import { personName } from "./person-name.ts";

test("an id is never shown as a name", () => {
  expect(personName({ id: "p_1", name: "Ada Martin" }, "Someone")).toBe("Ada Martin");
  expect(personName({ id: "p_1", name: "p_1" }, "Someone")).toBe("Someone");
  expect(personName(null, "Someone")).toBe("Someone");
});
