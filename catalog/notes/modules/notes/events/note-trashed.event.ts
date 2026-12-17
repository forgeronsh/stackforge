import { event, z } from "@stackforge/sdk";

export const noteTrashed = event({
  name: "note.trashed",
  description: "A note went to the trash.",
  payload: z.object({ id: z.string() }),
});
