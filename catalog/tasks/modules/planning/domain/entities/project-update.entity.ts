import { entity, z } from "@stackforge/sdk";

import { Health } from "./project.entity.ts";

/** A written update on a project, with its health: on track, at risk, off track. */
export const ProjectUpdate = entity(
  "ProjectUpdate",
  z.object({
    id: z.string(),
    projectId: z.string(),
    authorId: z.string(),
    health: Health,
    body: z.string().trim().min(1).max(20_000),
    at: z.date(),
  }),
);
export type ProjectUpdateRow = Readonly<z.output<typeof ProjectUpdate>>;
