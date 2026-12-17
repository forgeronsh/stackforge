import { action, domainError } from "@stackforge/sdk";

import { Project, ProjectFields, ProjectStatus } from "../domain/entities/project.entity.ts";

export const createProject = action(
  {
    name: "planning.createProject",
    description:
      "Create a project gathering the issues of one or more teams, with a lead, dates and a status (backlog, planned, started, paused, completed, canceled).",
    access: "write",
    input: ProjectFields.partial()
      .required({ name: true, teamIds: true })
      .extend({
        status: ProjectStatus.default("planned"),
      }),
    output: Project,
    cliArgs: ["name"],
  },
  async (input, { projects, modules, ids, clock, person, authorize }) => {
    for (const teamId of new Set(input.teamIds)) {
      const team = await modules.teams.team(teamId);
      authorize("team.file", team);
      if (team.archivedAt) throw domainError("CONFLICT", `The team ${team.key} is archived.`);
    }
    const draft = Project.create({
      name: input.name,
      summary: input.summary ?? "",
      description: input.description ?? "",
      color: input.color ?? "#5e6ad2",
      teamIds: input.teamIds,
      leadId: input.leadId ?? person.id,
      memberIds: input.memberIds ?? [person.id],
      priority: input.priority ?? 0,
      startDate: input.startDate ?? null,
      targetDate: input.targetDate ?? null,
      id: ids.next("pj"),
      status: "backlog",
      health: null,
      initiativeIds: [],
      startedAt: null,
      completedAt: null,
      canceledAt: null,
      archivedAt: null,
    });
    return projects.insert(Project.setStatus(Project.edit(draft, {}), input.status, clock.now()));
  },
);
