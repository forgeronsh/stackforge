import { event, z } from "@stackforge/sdk";

export const commentTold = event({
  name: "comment.told",
  description: "Someone wrote a comment: those it names, and those it answers, hear of it.",
  payload: z.object({
    pageId: z.string(),
    commentId: z.string(),
    actorId: z.string(),
    text: z.string(),
    namedIds: z.array(z.string()),
    threadIds: z.array(z.string()),
    ownerId: z.string(),
  }),
});
