import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { publishDocument } from "./publish-document.action.ts";
import { readDocument } from "./read-document.action.ts";
import { listDocuments } from "../queries/list-documents.query.ts";

test("one says it for oneself, once, and HR sees who is missing", async () => {
  const { app, as, ids } = await company();
  const { id } = await as.julie.run(publishDocument, { name: "Charter", text: "One.", must: true });
  await as.tom.run(readDocument, { id });
  await as.tom.run(readDocument, { id });
  const { readers, documents } = await as.julie.run(listDocuments, {});
  expect(readers).toBe(4);
  expect(documents[0]!.missing?.toSorted()).toEqual([ids.camille, ids.lea, ids.julie].toSorted());
  const stranger = app.as({ profile: "employee", id: "stranger" });
  await expect(stranger.run(readDocument, { id })).rejects.toMatchObject({ code: "CONFLICT" });
});
