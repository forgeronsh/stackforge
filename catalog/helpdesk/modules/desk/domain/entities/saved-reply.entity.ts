import { entity, z } from "@stackforge/sdk";

const SavedReplySchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(80),
  folder: z.string().trim().max(40),
  /** `{{first_name}}`, `{{ticket}}` and `{{agent_first_name}}` are filled when it is used. */
  text: z.string().trim().min(1).max(20_000),
  uses: z.int().min(0),
});

export type SavedReplyRow = Readonly<z.output<typeof SavedReplySchema>>;

export const SavedReply = entity("SavedReply", SavedReplySchema, {
  used: (reply): SavedReplyRow => SavedReplySchema.parse({ ...reply, uses: reply.uses + 1 }),
});
