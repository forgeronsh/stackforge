import { query, z } from "@stackforge/sdk";

import { Project, ProjectStatus, type ProjectRow } from "../domain/entities/project.entity.ts";

export const listProjects = query(
  {
    name: "planning.projects",
    description:
      "Projects by target date (the roadmap), optionally of one team, one initiative or some statuses; archived: true lists the archived ones.",
    access: "read",
    input: z.object({
      teamId: z.string().optional(),
      initiativeId: z.string().optional(),
      statuses: z.array(ProjectStatus).optional(),
      archived: z.boolean().default(false),
    }),
    output: z.array(Project),
  },
  async ({ teamId, initiativeId, statuses, archived }, { projects }) => {
    const all: ProjectRow[] = await projects.list();
    return all
      .filter(
        (p) =>
          (archived ? p.archivedAt !== null : p.archivedAt === null) &&
          (teamId === undefined || p.teamIds.includes(teamId)) &&
          (initiativeId === undefined || p.initiativeIds.includes(initiativeId)) &&
          (statuses === undefined || statuses.includes(p.status)),
      )
      .sort(
        (a, b) =>
          (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999") ||
          a.name.localeCompare(b.name),
      );
  },
);
