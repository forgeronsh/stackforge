import { entity, z } from "@stackforge/sdk";

/** A line under a request: a comment, or something that happened (sent back, withdrawn). */
const NoteSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  byId: z.string(),
  text: z.string().trim().min(1).max(4000),
  kind: z.enum(["comment", "event"]),
  at: z.date(),
});
export type NoteRow = Readonly<z.output<typeof NoteSchema>>;

export const Note = entity("Note", NoteSchema, {
  isComment: (note): boolean => note.kind === "comment",
});
