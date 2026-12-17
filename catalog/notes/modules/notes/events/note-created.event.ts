import { event, z } from "@stackforge/sdk";

export const noteCreated = event({
  name: "note.created",
  description: "Someone wrote a new note.",
  payload: z.object({
    id: z.string(),
    authorId: z.string(),
    visibility: z.enum(["team", "private"]),
  }),
});
