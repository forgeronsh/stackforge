import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { publishDocument } from "./publish-document.action.ts";
import { readDocument } from "./read-document.action.ts";
import { remindReaders } from "./remind-readers.action.ts";

test("only those who did not read are reminded", async () => {
  const { app, as } = await company();
  const { id } = await as.julie.run(publishDocument, { name: "Charter", text: "One.", must: true });
  await as.tom.run(readDocument, { id });
  expect(await as.julie.run(remindReaders, { id })).toEqual({ told: 3 });
  expect(app.outbox["in-app"].map((sent) => sent.to).toSorted()).toEqual([
    "camille",
    "julie",
    "lea",
  ]);
});
