import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { getVersion } from "../queries/get-version.query.ts";
import { listVersions } from "../queries/list-versions.query.ts";
import { readPage } from "../queries/read-page.query.ts";
import { restoreVersion } from "./restore-version.action.ts";
import { writePage } from "./write-page.action.ts";

test("going back is one more line in the history, and can be undone", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns", { markdown: "Within 48 h" });
  await ada.run(writePage, { page: id, revision: 1, markdown: "Within 24 h" });
  const { versions } = await ada.run(listVersions, { page: id });
  const says = async () => (await ada.run(readPage, { page: id })).markdown;

  const first = { version: versions.at(-1)!.id };
  await expect(bob.run(restoreVersion, first)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const { undo } = await ada.run(restoreVersion, first);
  expect(await says()).toBe("Within 48 h\n");
  expect((await ada.run(listVersions, { page: id })).versions[0]).toMatchObject({
    number: 3,
    summary: "Back to version 1",
  });
  await ada.run(restoreVersion, { version: undo });
  expect(await says()).toBe("Within 24 h\n");
});

test("a version shows what it changed", async () => {
  const { ada, page } = await withSpace();
  const { id } = await page("Returns", { markdown: "Within 48 h" });
  await ada.run(writePage, { page: id, revision: 1, markdown: "Within 24 h" });
  const [last] = (await ada.run(listVersions, { page: id })).versions;
  const { content } = await ada.run(getVersion, { version: last!.id });
  const text = JSON.stringify(content);
  expect(text).toContain('"removed"');
  expect(text).toContain('"added"');
});
