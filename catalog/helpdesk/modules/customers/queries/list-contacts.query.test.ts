import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { listContacts } from "./list-contacts.query.ts";

test("people are found by name or address, with their company", async () => {
  const { app } = await withTicket();
  for (const search of ["", "arn", "julien@transalp.test"])
    expect(await app.run(listContacts, { search })).toMatchObject([
      { name: "Julien Arnaud", company: "Transalp" },
    ]);
  expect(await app.run(listContacts, { search: "zzz" })).toEqual([]);
});
