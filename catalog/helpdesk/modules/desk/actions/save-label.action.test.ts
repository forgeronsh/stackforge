import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { saveLabel } from "./save-label.action.ts";

test("a new label takes the least used color; it is renamed in place", async () => {
  const app = mount();
  const one = await app.run(saveLabel, { name: "Returns" });
  const two = await app.run(saveLabel, { name: "Invoices" });
  expect(one.color).not.toBe(two.color);
  expect(await app.run(saveLabel, { id: one.id, name: "Return" })).toEqual({
    ...one,
    name: "Return",
  });
  await expect(app.run(saveLabel, { name: "invoices" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(app.run(saveLabel, {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
