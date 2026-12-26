import { action, z } from "@stackforge/sdk";

export const deleteReply = action(
  {
    name: "desk.deleteReply",
    description: "Delete a saved reply; restore: true brings it back within 30 days.",
    access: "write",
    input: z.object({ id: z.string(), restore: z.boolean().default(false) }),
    output: z.object({ id: z.string() }),
    cliArgs: ["id"],
  },
  async ({ id, restore }, { replies }) => {
    await (restore ? replies.restore(id) : replies.delete(id));
    return { id };
  },
);
