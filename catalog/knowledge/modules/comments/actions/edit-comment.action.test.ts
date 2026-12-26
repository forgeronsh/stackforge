import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { addComment } from "./add-comment.action.ts";
import { editComment } from "./edit-comment.action.ts";

test("only its author changes what a comment says", async () => {
  const { ada, cy, page } = await withSpace();
  const { id } = await page("Returns");
  const { id: comment } = await cy.run(addComment, { page: id, body: "Rak 4" });
  expect(await cy.run(editComment, { comment, body: "Rack 4" })).toMatchObject({
    body: "Rack 4",
    editedAt: expect.any(Date),
  });
  await expect(ada.run(editComment, { comment, body: "Rack 5" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
