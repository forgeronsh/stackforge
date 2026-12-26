import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listComments } from "../queries/list-comments.query.ts";
import { addComment } from "./add-comment.action.ts";
import { placeComments } from "./place-comments.action.ts";

test("a comment follows its words, and keeps them once they are gone", async () => {
  const { ada, page } = await withSpace();
  const { id } = await page("Returns");
  const anchor = { from: 4, to: 17, revision: 1 };
  const { id: comment } = await ada.run(addComment, {
    ...{ page: id, body: "Which one?", quote: "the grey rack", anchor },
  });
  const place = (to: typeof anchor | null) =>
    ada.run(placeComments, { page: id, places: [{ comment, anchor: to }] });
  const read = async () => (await ada.run(listComments, { page: id }))[0]!;
  await place({ from: 9, to: 22, revision: 2 });
  expect((await read()).anchor).toEqual({ from: 9, to: 22, revision: 2 });
  await place(null);
  expect(await read()).toMatchObject({ anchor: null, quote: "the grey rack" });
});
