import { action, z } from "@stackforge/sdk";

export const joinPage = action(
  {
    name: "pages.join",
    description: "Whether the person follows a page live: only those who open it.",
    access: "read",
    input: z.object({ channel: z.string(), key: z.string().nullable() }),
    output: z.boolean(),
  },
  async ({ key }, { pages }) => key !== null && (await pages.find(key)) !== null,
);
