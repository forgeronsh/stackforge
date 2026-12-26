import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { publishPost } from "./publish-post.action.ts";
import { listNews } from "../queries/list-news.query.ts";
import { likePost } from "./like-post.action.ts";

test("a like counts once, and is taken back", async () => {
  const { as } = await company();
  const { id } = await as.julie.run(publishPost, { title: "Closing", text: "At 2 p.m." });
  await as.tom.run(likePost, { id, liked: true });
  await as.tom.run(likePost, { id, liked: true });
  await as.lea.run(likePost, { id, liked: true });
  expect((await as.tom.run(listNews, {}))[0]).toMatchObject({ likes: 2, liked: true });
  await as.tom.run(likePost, { id, liked: false });
  expect((await as.tom.run(listNews, {}))[0]).toMatchObject({ likes: 1, liked: false });
});
