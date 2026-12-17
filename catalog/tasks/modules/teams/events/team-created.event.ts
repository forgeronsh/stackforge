import { event, z } from "@stackforge/sdk";

export const teamCreated = event({
  name: "team.created",
  description: "An admin created a team, with its default workflow.",
  payload: z.object({ id: z.string(), key: z.string(), name: z.string() }),
});
