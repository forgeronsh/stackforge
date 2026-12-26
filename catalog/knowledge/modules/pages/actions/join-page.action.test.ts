import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { writePage } from "./write-page.action.ts";

test("a page is followed live by those who open it", async () => {
  const { ada, bob, cy, page } = await withSpace();
  const { id } = await page("Returns", { draft: true });
  const open = await cy.join("page", { key: id });
  await expect(bob.join("page", { key: id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await ada.run(writePage, { page: id, revision: 1, markdown: "New" });
  expect(open.messages).toMatchObject([{ event: "changed", data: { by: "p_ada" } }]);
});
