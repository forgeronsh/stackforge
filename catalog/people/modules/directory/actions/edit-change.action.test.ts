import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { changePerson } from "./change-person.action.ts";
import { editChange } from "./edit-change.action.ts";
import { listChanges } from "../queries/list-changes.query.ts";

test("a planned change moves, is cancelled and comes back", async () => {
  const { as, ids } = await company();
  const { id } = await as.julie.run(changePerson, {
    personId: ids.tom,
    field: "site",
    to: "Gerland",
    on: "2027-02-01",
  });
  expect((await as.julie.run(editChange, { id, on: "2027-03-01" })).on).toBe("2027-03-01");
  await as.julie.run(editChange, { id, cancelled: true });
  expect(await as.julie.run(listChanges, {})).toEqual([]);
  await as.julie.run(editChange, { id, cancelled: false });
  expect(await as.julie.run(listChanges, {})).toHaveLength(1);
  await expect(as.julie.run(editChange, { id, on: "2026-12-01" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

test("what is done is done", async () => {
  const { as, ids } = await company();
  const today = { personId: ids.tom, field: "site", to: "Gerland", on: "2027-01-01" } as const;
  const { id } = await as.julie.run(changePerson, today);
  await expect(as.julie.run(editChange, { id, cancelled: true })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
