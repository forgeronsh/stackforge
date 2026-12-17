import { event, z } from "@stackforge/sdk";

export const issueUpdated = event({
  name: "issue.updated",
  description: "Fields of an issue changed: status, assignee, priority, labels and the others.",
  payload: z.object({
    issueId: z.string(),
    key: z.string(),
    title: z.string(),
    actorId: z.string(),
    changes: z.array(z.object({ field: z.string(), from: z.unknown(), to: z.unknown() })),
    subscriberIds: z.array(z.string()),
  }),
});
