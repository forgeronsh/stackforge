import { event, z } from "@stackforge/sdk";

export const issueCreated = event({
  name: "issue.created",
  description: "Someone filed an issue; its assignee and subscribers hear of it.",
  payload: z.object({
    issueId: z.string(),
    key: z.string(),
    title: z.string(),
    teamId: z.string(),
    actorId: z.string(),
    assigneeId: z.string().nullable(),
    triage: z.boolean(),
    subscriberIds: z.array(z.string()),
  }),
});
