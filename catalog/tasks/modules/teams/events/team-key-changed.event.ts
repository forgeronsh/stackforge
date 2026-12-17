import { event, z } from "@stackforge/sdk";

export const teamKeyChanged = event({
  name: "team.keyChanged",
  description:
    "A team took a new key: its issues take keys with it, and the old keys still open them.",
  payload: z.object({ teamId: z.string(), from: z.string(), to: z.string() }),
});
