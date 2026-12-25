import { uploadFile } from "@stackforge/sdk/pages";
import type { TestApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startUpload } from "./start-upload.action.ts";
import { addPaper } from "./add-paper.action.ts";
import { removePaper } from "./remove-paper.action.ts";
import { listPapers } from "../queries/list-papers.query.ts";

const contract = async (app: TestApp, hr: TestApp, personId: string) => {
  const file = new Blob(["%PDF-1.7"], { type: "application/pdf" });
  const { fileKey, ...upload } = await hr.run(startUpload, {
    size: file.size,
    contentType: "application/pdf",
  });
  await uploadFile(upload, file, { fetch: app.fetch });
  return hr.run(addPaper, { personId, name: "Contract", on: "2020-01-06", fileKey });
};

test("HR removes a paper, the person does not", async () => {
  const { app, as, ids } = await company();
  const { id } = await contract(app, as.julie, ids.tom);
  await expect(as.tom.run(removePaper, { id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await as.julie.run(removePaper, { id });
  expect(await as.tom.run(listPapers, {})).toEqual([]);
});
