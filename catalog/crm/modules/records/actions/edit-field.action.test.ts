import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { defineField } from "./define-field.action.ts";
import { editField } from "./edit-field.action.ts";

test("renames a field and changes its options", async () => {
  const app = mount();
  const kind = "companies" as const;
  const { id } = await app.run(defineField, {
    kind,
    label: "Area",
    type: "choice",
    options: ["North"],
  });
  const next = { label: "Region", options: ["North", "South"] };
  expect(await app.run(editField, { kind, fieldId: id, ...next })).toMatchObject(next);
});
