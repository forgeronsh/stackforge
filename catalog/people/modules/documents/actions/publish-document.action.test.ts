import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { publishDocument } from "./publish-document.action.ts";
import { listDocuments } from "../queries/list-documents.query.ts";

test("HR publishes a text for everyone", async () => {
  const { as } = await company();
  const charter = { name: "Remote work charter", text: "Two days a week.", must: true };
  await expect(as.lea.run(publishDocument, charter)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await as.julie.run(publishDocument, charter);
  const { documents, readers } = await as.tom.run(listDocuments, {});
  expect(documents).toMatchObject([{ ...charter, read: false, file: false, missing: null }]);
  expect(readers).toBeNull();
});

test("a document is not empty, and its file must have arrived", async () => {
  const { as } = await company();
  await expect(as.julie.run(publishDocument, { name: "Empty" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    as.julie.run(publishDocument, { name: "Lost", fileKey: "documents/fi_none" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
