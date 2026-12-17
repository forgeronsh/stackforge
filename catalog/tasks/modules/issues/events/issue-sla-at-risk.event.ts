import { event, z } from "@stackforge/sdk";

export const issueSlaAtRisk = event({
  name: "issue.slaAtRisk",
  description:
    "An open issue's SLA breaches within the hour, or has breached: its assignee and subscribers hear of it once.",
  payload: z.object({
    issueId: z.string(),
    key: z.string(),
    title: z.string(),
    breachesAt: z.string(),
    breached: z.boolean(),
    assigneeId: z.string().nullable(),
    subscriberIds: z.array(z.string()),
  }),
});
