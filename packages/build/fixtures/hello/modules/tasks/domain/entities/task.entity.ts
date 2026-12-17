import { entity, z } from "@stackforge/sdk";

export const Task = entity(
  "Task",
  z.object({
    id: z.string(),
    title: z.string().min(1).max(200),
    done: z.boolean(),
    createdAt: z.date(),
  }),
);
