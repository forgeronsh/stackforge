import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { setAccess } from "../../spaces/actions/set-access.action.ts";
import { listComments } from "../queries/list-comments.query.ts";
import { addComment } from "./add-comment.action.ts";
import { settleComment } from "./settle-comment.action.ts";

test("comments and their answers, and each hears of what concerns them", async () => {
  const { ada, bob, cy, space, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(setAccess, { space: space.id, subject: "everyone", role: "comment" });
  const first = await bob.run(addComment, {
    page: id,
    body: "Where on Saturdays, [Cy](person:p_cy)?",
    quote: "the grey rack",
    anchor: { from: 4, to: 17, revision: 1 },
  });
  const answer = await cy.run(addComment, { page: id, body: "Rack 4.", thread: first.id });
  await ada.run(addComment, { page: id, body: "Thanks", thread: answer.id });
  expect(await ada.run(listComments, { page: id })).toMatchObject([
    { quote: "the grey rack", answers: [{ body: "Rack 4." }, { body: "Thanks" }] },
  ]);
  const heard = async (who: typeof ada) =>
    (await who.run(listInbox, {})).map((l) => `${l.kind}, ${l.actorId}: ${l.text}`).sort();
  expect(await heard(cy)).toEqual([
    "mention, p_bob: Where on Saturdays, @Cy?",
    "reply, p_ada: Thanks",
  ]);
  expect(await heard(bob)).toEqual(["reply, p_ada: Thanks", "reply, p_cy: Rack 4."]);
  expect(await heard(ada)).toEqual([
    "comment, p_bob: Where on Saturdays, @Cy?",
    "comment, p_cy: Rack 4.",
  ]);
});

test("a reader does not comment, and an answer opens a settled thread again", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  await expect(bob.run(addComment, { page: id, body: "Hi" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const { id: thread } = await ada.run(addComment, { page: id, body: "Check this" });
  await ada.run(settleComment, { comment: thread });
  await ada.run(addComment, { page: id, body: "Not yet", thread });
  expect(await ada.run(listComments, { page: id })).toMatchObject([{ settledAt: null }]);
});
