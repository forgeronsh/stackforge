import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { versions } from "../data/tables/versions.table.ts";
import { trashedPages } from "../queries/trashed-pages.query.ts";
import { addFile } from "./add-file.action.ts";
import { erasePage } from "./erase-page.action.ts";
import { trashPage } from "./trash-page.action.ts";

test("only a page of the trash is erased, with its history", async () => {
  const { app, ada, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(addFile, { page: id, name: "a.pdf", size: 3, type: "application/pdf" });
  await expect(ada.run(erasePage, { page: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await ada.run(trashPage, { page: id });
  await ada.run(erasePage, { page: id });
  expect(await ada.run(trashedPages, {})).toEqual([]);
  expect(await app.rows(versions)).toEqual([]);
});
