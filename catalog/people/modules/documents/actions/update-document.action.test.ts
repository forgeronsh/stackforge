import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { publishDocument } from "./publish-document.action.ts";
import { readDocument } from "./read-document.action.ts";
import { listDocuments } from "../queries/list-documents.query.ts";
import { updateDocument } from "./update-document.action.ts";

test("a new text is read again, a new name is not", async () => {
  const { as } = await company();
  const { id } = await as.julie.run(publishDocument, { name: "Charter", text: "One.", must: true });
  await as.tom.run(readDocument, { id });
  const read = async () => (await as.tom.run(listDocuments, {})).documents[0]?.read;
  await as.julie.run(updateDocument, { id, name: "Remote work charter" });
  expect(await read()).toBe(true);
  expect((await as.julie.run(updateDocument, { id, text: "Two." })).version).toBe(2);
  expect(await read()).toBe(false);
  await as.julie.run(updateDocument, { id, archived: true });
  expect(await read()).toBeUndefined();
  await expect(as.julie.run(updateDocument, { id, text: "" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
