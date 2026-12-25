import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { getPage } from "../queries/get-page.query.ts";
import { recentPages } from "../queries/recent-pages.query.ts";
import { visitPage } from "./visit-page.action.ts";

test("readings are counted by month, and Recent is each person's own", async () => {
  const { app, ada, bob, page } = await withSpace();
  const [one, two] = [await page("Returns"), await page("Opening")];
  await ada.run(visitPage, { page: one.id });
  await bob.run(visitPage, { page: one.id });
  app.clock.jump("1 hour");
  await ada.run(visitPage, { page: two.id });
  expect((await bob.run(getPage, { page: one.id })).reads).toBe(2);
  expect((await ada.run(recentPages, {})).map((p) => p.title)).toEqual(["Opening", "Returns"]);
  app.clock.jump("40 days");
  await ada.run(visitPage, { page: one.id });
  expect((await ada.run(getPage, { page: one.id })).reads).toBe(1);
  expect((await ada.run(recentPages, {})).map((p) => p.title)).toEqual(["Returns", "Opening"]);
});
