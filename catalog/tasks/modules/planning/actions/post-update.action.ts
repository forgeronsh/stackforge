import { action, z } from "@stackforge/sdk";

import { Health, Project } from "../domain/entities/project.entity.ts";
import { ProjectUpdate } from "../domain/entities/project-update.entity.ts";

export const postUpdate = action(
  {
    name: "planning.postUpdate",
    description:
      "Write an update on a project with its health (onTrack, atRisk, offTrack); the project shows the latest health.",
    access: "write",
    input: z.object({
      projectId: z.string(),
      health: Health,
      body: z.string().trim().min(1).max(20_000),
    }),
    output: ProjectUpdate,
    cliArgs: ["projectId", "health", "body"],
  },
  async ({ projectId, health, body }, { projects, updates, ids, caller, clock }) => {
    const project = await projects.get(projectId);
    await projects.update(Project.create({ ...project, health }));
    return updates.insert(
      ProjectUpdate.create({
        id: ids.next("pu"),
        projectId,
        authorId: caller.id,
        health,
        body,
        at: clock.now(),
      }),
    );
  },
);
