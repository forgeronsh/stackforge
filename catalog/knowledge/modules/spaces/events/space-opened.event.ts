import { event, z } from "@stackforge/sdk";

export const spaceOpened = event({
  name: "space.opened",
  description: "Who opens a space, or writes in it, is no longer the same.",
  payload: z.object({ spaceId: z.string() }),
});
