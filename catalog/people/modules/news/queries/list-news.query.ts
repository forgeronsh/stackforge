import { query, z } from "@stackforge/sdk";

import { Post, type PostRow } from "../domain/entities/post.entity.ts";

export const listNews = query(
  {
    name: "news.list",
    description: "The last ten posts of the company, newest first, with their likes.",
    access: "read",
    input: z.object({}),
    output: z.array(Post.extend({ likes: z.number(), liked: z.boolean() })),
  },
  async (_input, { posts, likes, person }) => {
    const rows: PostRow[] = await posts.list({ orderBy: { at: "desc" }, limit: 10 });
    const list = [];
    for (const row of rows)
      list.push({
        ...row,
        likes: await likes.count({ postId: row.id }),
        liked: (await likes.find(`${row.id}:${person.id}`)) !== null,
      });
    return list;
  },
);
