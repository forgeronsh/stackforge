import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listVersions } from "../queries/list-versions.query.ts";
import { nameVersion } from "./name-version.action.ts";
import { writePage } from "./write-page.action.ts";

test("a named version stays as it is: the next change starts another one", async () => {
  const { ada, page } = await withSpace();
  const { id } = await page("Returns");
  const list = async () => (await ada.run(listVersions, { page: id })).versions;
  await ada.run(writePage, { page: id, revision: 1, markdown: "One" });
  await ada.run(nameVersion, { version: (await list())[0]!.id, name: "Before the move" });
  await ada.run(writePage, { page: id, revision: 2, markdown: "Two" });
  expect((await list()).map((v) => v.name)).toEqual([null, "Before the move", null]);
});
