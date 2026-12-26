import { action, z } from "@stackforge/sdk";

export const deleteRule = action(
  {
    name: "desk.deleteRule",
    description: "Delete a rule; restore: true brings it back within 30 days.",
    access: "admin",
    input: z.object({ id: z.string(), restore: z.boolean().default(false) }),
    output: z.object({ id: z.string() }),
    cliArgs: ["id"],
  },
  async ({ id, restore }, { rules }) => {
    await (restore ? rules.restore(id) : rules.delete(id));
    return { id };
  },
);
