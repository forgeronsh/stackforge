import { action, z } from "@stackforge/sdk";

export const removePost = action(
  {
    name: "news.remove",
    description: "Take a post off the home page, for good.",
    access: "hr",
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
  },
  async ({ id }, { posts }) => {
    await posts.delete(id);
    return { id };
  },
);
