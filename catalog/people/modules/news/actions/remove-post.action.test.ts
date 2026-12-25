import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { publishPost } from "./publish-post.action.ts";
import { listNews } from "../queries/list-news.query.ts";
import { likePost } from "./like-post.action.ts";
import { removePost } from "./remove-post.action.ts";

test("HR takes a post off, with its likes", async () => {
  const { app, as } = await company();
  const { id } = await as.julie.run(publishPost, { title: "Closing", text: "At 2 p.m." });
  await as.tom.run(likePost, { id, liked: true });
  await expect(as.tom.run(removePost, { id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await as.julie.run(removePost, { id });
  expect(await as.tom.run(listNews, {})).toEqual([]);
  expect(await app.rows("likes")).toEqual([]);
});
