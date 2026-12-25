import { action, z } from "@stackforge/sdk";

export const likePost = action(
  {
    name: "news.like",
    description: "Like a post, or take the like back.",
    access: "write",
    input: z.object({ id: z.string(), liked: z.boolean() }),
    output: z.object({ id: z.string(), liked: z.boolean() }),
  },
  async ({ id, liked }, { posts, likes, person }) => {
    await posts.get(id);
    const key = `${id}:${person.id}`;
    const now = (await likes.find(key)) !== null;
    if (liked && !now) await likes.insert({ id: key, postId: id, memberId: person.id });
    if (!liked && now) await likes.delete(key);
    return { id, liked };
  },
);
