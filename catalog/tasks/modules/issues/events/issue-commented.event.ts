import { event, z } from "@stackforge/sdk";

export const issueCommented = event({
  name: "issue.commented",
  description: "Someone commented on an issue; mentioned people and subscribers hear of it.",
  payload: z.object({
    issueId: z.string(),
    key: z.string(),
    title: z.string(),
    commentId: z.string(),
    actorId: z.string(),
    excerpt: z.string(),
    mentionIds: z.array(z.string()),
    subscriberIds: z.array(z.string()),
  }),
});
