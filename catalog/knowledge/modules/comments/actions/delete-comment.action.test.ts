import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listComments } from "../queries/list-comments.query.ts";
import { addComment } from "./add-comment.action.ts";
import { deleteComment } from "./delete-comment.action.ts";

test("a thread goes with its answers; a reader deletes nothing", async () => {
  const { ada, bob, cy, page } = await withSpace();
  const { id } = await page("Returns");
  const { id: thread } = await cy.run(addComment, { page: id, body: "Rack 4?" });
  await ada.run(addComment, { page: id, body: "Yes", thread });
  await expect(bob.run(deleteComment, { comment: thread })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await cy.run(deleteComment, { comment: thread });
  expect(await ada.run(listComments, { page: id })).toEqual([]);
});
