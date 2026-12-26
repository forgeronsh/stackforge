import { uploadFile } from "@stackforge/sdk/pages";
import type { TestApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startUpload } from "./start-upload.action.ts";
import { addPaper } from "./add-paper.action.ts";
import { listPapers } from "../queries/list-papers.query.ts";
import { openPaper } from "../queries/open-paper.query.ts";

const contract = async (app: TestApp, hr: TestApp, personId: string) => {
  const file = new Blob(["%PDF-1.7"], { type: "application/pdf" });
  const { fileKey, ...upload } = await hr.run(startUpload, {
    size: file.size,
    contentType: "application/pdf",
  });
  await uploadFile(upload, file, { fetch: app.fetch });
  return hr.run(addPaper, { personId, name: "Contract", on: "2020-01-06", fileKey });
};

test("the papers of someone are theirs and HR's, not their manager's", async () => {
  const { app, as, ids } = await company();
  const { id } = await contract(app, as.julie, ids.tom);
  expect(app.outbox["in-app"].at(-1)).toMatchObject({ to: "tom" });
  expect(await as.tom.run(listPapers, {})).toMatchObject([{ id, name: "Contract" }]);
  expect(await as.julie.run(listPapers, { personId: ids.tom })).toHaveLength(1);
  expect(await as.lea.run(listPapers, { personId: ids.tom })).toEqual([]);
  expect((await as.tom.run(openPaper, { id })).url).toContain("https://");
  await expect(as.lea.run(openPaper, { id })).rejects.toMatchObject({ code: "NOT_FOUND" });
});
