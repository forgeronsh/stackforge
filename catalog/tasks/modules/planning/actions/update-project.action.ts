import { action, z } from "@stackforge/sdk";

import { Project, ProjectFields, ProjectStatus } from "../domain/entities/project.entity.ts";

export const updateProject = action(
  {
    name: "planning.updateProject",
    description:
      "Change a project: name, summary, description, teams, lead, members, priority, dates, status; archive: true archives it, false restores it.",
    access: "write",
    input: ProjectFields.partial().extend({
      projectId: z.string(),
      status: ProjectStatus.optional(),
      archive: z.boolean().optional(),
    }),
    output: Project,
  },
  async ({ projectId, status, archive, ...changes }, { projects, modules, clock, authorize }) => {
    let project = await projects.get(projectId);
    for (const teamId of changes.teamIds ?? [])
      if (!project.teamIds.includes(teamId))
        authorize("team.file", await modules.teams.team(teamId));
    if (archive === false) project = Project.restore(project);
    if (Object.keys(changes).length > 0) project = Project.edit(project, changes);
    if (status !== undefined) project = Project.setStatus(project, status, clock.now());
    if (archive === true) project = Project.archive(project, clock.now());
    return projects.update(project);
  },
);
