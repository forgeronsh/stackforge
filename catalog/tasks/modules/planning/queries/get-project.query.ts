import { query, z } from "@stackforge/sdk";

import { Milestone, type MilestoneRow } from "../domain/entities/milestone.entity.ts";
import { Project } from "../domain/entities/project.entity.ts";
import { ProjectUpdate, type ProjectUpdateRow } from "../domain/entities/project-update.entity.ts";

export const getProject = query(
  {
    name: "planning.project",
    description: "A project with its milestones in order and its updates, newest first.",
    access: "read",
    input: z.object({ projectId: z.string() }),
    output: z.object({
      project: Project,
      milestones: z.array(Milestone),
      updates: z.array(ProjectUpdate),
    }),
  },
  async ({ projectId }, { projects, milestones, updates }) => {
    const project = await projects.get(projectId);
    const ms: MilestoneRow[] = await milestones.list({ where: { projectId } });
    const ups: ProjectUpdateRow[] = await updates.list({ where: { projectId } });
    return {
      project,
      milestones: ms.sort((a, b) => a.position - b.position),
      updates: ups.sort((a, b) => b.at.getTime() - a.at.getTime()),
    };
  },
);
