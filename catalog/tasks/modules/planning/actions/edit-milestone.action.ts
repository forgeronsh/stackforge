import { action, z } from "@stackforge/sdk";

import { Milestone, MilestoneFields } from "../domain/entities/milestone.entity.ts";

export const editMilestone = action(
  {
    name: "planning.editMilestone",
    description:
      "Rename a milestone, change its date, or delete it (delete: true): its issues stay in the project.",
    access: "write",
    input: MilestoneFields.partial().extend({
      milestoneId: z.string(),
      delete: z.boolean().default(false),
    }),
    output: Milestone,
    emits: ["milestone.deleted"],
  },
  async ({ milestoneId, delete: remove, ...changes }, { milestones, events }) => {
    const milestone = await milestones.get(milestoneId);
    if (remove) {
      await milestones.delete(milestoneId);
      events.emit("milestone.deleted", { milestoneId, projectId: milestone.projectId });
      return milestone;
    }
    return milestones.update(Milestone.edit(milestone, changes));
  },
);
