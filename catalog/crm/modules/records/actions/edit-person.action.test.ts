import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { editPerson } from "./edit-person.action.ts";

test("changes what is given", async () => {
  const { app, person } = await withDeal();
  const nadia = await app.run(editPerson, {
    personId: person.id,
    set: { role: "Supply chain director", decides: true, email: null },
  });
  expect(nadia).toMatchObject({ name: "Nadia Roche", decides: true, email: null });
});
