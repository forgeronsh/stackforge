import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { publishPost } from "./publish-post.action.ts";
import { listNews } from "../queries/list-news.query.ts";

test("HR writes the news, everyone reads them", async () => {
  const { as } = await company();
  const post = { title: "Closing", text: "At 2 p.m." };
  await expect(as.tom.run(publishPost, post)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await as.julie.run(publishPost, post);
  expect(await as.tom.run(listNews, {})).toMatchObject([{ ...post, authorId: "julie", likes: 0 }]);
});
