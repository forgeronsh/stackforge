import { uploadFile } from "@stackforge/sdk/pages";
import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { getFile } from "../queries/get-file.query.ts";
import { addFile } from "./add-file.action.ts";

test("a file belongs to its page: whoever does not open it gets no address", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns", { draft: true });
  const file = { page: id, name: "Returns / form?.pdf", size: 3, type: "application/pdf" };
  const { key, upload } = await ada.run(addFile, file);
  await uploadFile(upload as Parameters<typeof uploadFile>[0], new Blob(["abc"]), {
    fetch: ada.fetch,
  });
  expect(key).toMatch(new RegExp(`^pages/${id}/[^/]+/Returns _ form_.pdf$`));
  expect((await ada.run(getFile, { key })).url).toContain("http");
  await expect(bob.run(getFile, { key })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(bob.run(addFile, file)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(ada.run(getFile, { key: "secrets/x" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
