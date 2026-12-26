import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { listDeals } from "../queries/list-deals.query.ts";
import { listFields } from "../queries/list-fields.query.ts";
import { defineField } from "./define-field.action.ts";
import { editDeals } from "./edit-deals.action.ts";
import { removeField } from "./remove-field.action.ts";

test("a field removed comes back with its values", async () => {
  const { app, deal } = await withDeal();
  const kind = "deals" as const;
  const { id: fieldId } = await app.run(defineField, { kind, label: "Pallets", type: "number" });
  await app.run(editDeals, { ids: [deal.id], set: { custom: { [fieldId]: 180 } } });
  const value = async () => (await app.run(listDeals, {})).rows[0]!.custom[fieldId];
  await app.run(removeField, { kind, fieldId });
  expect((await app.run(listFields, {})).deals).toEqual([]);
  await app.run(removeField, { kind, fieldId, removed: false });
  expect((await app.run(listFields, {})).deals).toHaveLength(1);
  expect(await value()).toBe(180);
});
