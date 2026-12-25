import { uploadFile } from "@stackforge/sdk/pages";
import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startUpload } from "./start-upload.action.ts";
import { publishDocument } from "./publish-document.action.ts";
import { openDocument } from "../queries/open-document.query.ts";

test("a file sent by HR is opened by everyone", async () => {
  const { app, as } = await company();
  const file = new Blob(["%PDF-1.7"], { type: "application/pdf" });
  const { fileKey, ...upload } = await as.julie.run(startUpload, {
    size: file.size,
    contentType: "application/pdf",
  });
  await uploadFile(upload, file, { fetch: app.fetch });
  const { id } = await as.julie.run(publishDocument, { name: "Internal rules", fileKey });
  const { url } = await as.tom.run(openDocument, { id });
  expect(await (await app.fetch(url)).text()).toBe("%PDF-1.7");
});
