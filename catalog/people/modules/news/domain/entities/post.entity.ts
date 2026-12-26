import { entity, z } from "@stackforge/sdk";

export const Post = entity(
  "Post",
  z.object({
    id: z.string(),
    title: z.string().trim().min(1).max(120),
    text: z.string().trim().min(1).max(2000),
    /** The account of who wrote it. */
    authorId: z.string(),
    at: z.date(),
  }),
  {},
);
export type PostRow = Readonly<z.output<typeof Post>>;
