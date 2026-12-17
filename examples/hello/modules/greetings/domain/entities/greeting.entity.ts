import { entity, z } from "@stackforge/sdk";

export const Greeting = entity(
  "Greeting",
  z.object({
    id: z.string(),
    name: z.string().trim().min(1).max(60),
    message: z.string(),
    saidAt: z.date(),
  }),
);
