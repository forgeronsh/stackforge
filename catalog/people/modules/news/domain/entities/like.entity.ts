import { entity, z } from "@stackforge/sdk";

/** Someone liked a post. Its id says both. */
export const Like = entity(
  "Like",
  z.object({ id: z.string(), postId: z.string(), memberId: z.string() }),
  {},
);
