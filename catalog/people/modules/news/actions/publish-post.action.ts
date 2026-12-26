import { action } from "@stackforge/sdk";

import { Post } from "../domain/entities/post.entity.ts";

export const publishPost = action(
  {
    name: "news.publish",
    description: "Tell the whole company something, on the home page of People.",
    access: "hr",
    input: Post.pick({ title: true, text: true }),
    output: Post,
  },
  async (input, { posts, ids, person, clock }) =>
    posts.insert({ ...input, id: ids.next("po"), authorId: person.id, at: clock.now() }),
);
