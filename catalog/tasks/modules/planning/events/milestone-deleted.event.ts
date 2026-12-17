import { event, z } from "@stackforge/sdk";

export const milestoneDeleted = event({
  name: "milestone.deleted",
  description: "A milestone was deleted: its issues stay in the project, without milestone.",
  payload: z.object({ milestoneId: z.string(), projectId: z.string() }),
});
