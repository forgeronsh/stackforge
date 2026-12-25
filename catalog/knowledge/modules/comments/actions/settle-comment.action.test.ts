import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { addComment } from "./add-comment.action.ts";
import { settleComment } from "./settle-comment.action.ts";

test("a thread is settled from any of its comments, and opened again", async () => {
  const { ada, bob, cy, page } = await withSpace();
  const { id } = await page("Returns");
  const { id: thread } = await cy.run(addComment, { page: id, body: "Rack 4?" });
  const { id: answer } = await ada.run(addComment, { page: id, body: "Yes", thread });
  expect(await ada.run(settleComment, { comment: answer })).toMatchObject({
    id: thread,
    settledBy: "p_ada",
  });
  expect(await cy.run(settleComment, { comment: thread, on: false })).toMatchObject({
    settledAt: null,
  });
  await expect(bob.run(settleComment, { comment: thread })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
