import { expect, test } from "vitest";

import { bob, mount } from "../../../test-app.ts";
import { listFields } from "../queries/list-fields.query.ts";
import { defineField } from "./define-field.action.ts";

test("a manager adds a field, a member does not", async () => {
  const app = mount();
  const field = { kind: "deals" as const, label: "Cold chain", type: "boolean" as const };
  await expect(app.as(bob).run(defineField, field)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await app.run(defineField, field);
  const fields = await app.run(listFields, {});
  expect(fields.deals).toMatchObject([{ label: "Cold chain", type: "boolean" }]);
  expect(fields.people).toEqual([]);
});
