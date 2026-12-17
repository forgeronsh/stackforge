import { action, z } from "@stackforge/sdk";

import { Milestone, MilestoneFields } from "../domain/entities/milestone.entity.ts";

export const addMilestone = action(
  {
    name: "planning.addMilestone",
    description:
      "Add a milestone at the end of a project: a stage with a name and maybe a target date.",
    access: "write",
    input: MilestoneFields.partial().required({ name: true }).extend({ projectId: z.string() }),
    output: Milestone,
    cliArgs: ["projectId", "name"],
  },
  async ({ projectId, ...fields }, { projects, milestones, ids }) => {
    await projects.get(projectId);
    const position = await milestones.count({ projectId });
    return milestones.insert(
      Milestone.create({
        id: ids.next("ms"),
        projectId,
        name: fields.name,
        description: fields.description ?? "",
        targetDate: fields.targetDate ?? null,
        position,
      }),
    );
  },
);
