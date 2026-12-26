import { action, z } from "@stackforge/sdk";

import type { Desk } from "../services/desk.service.ts";

export const trashPage = action(
  {
    name: "pages.trash",
    description: "Put a page in the trash with everything under it. It stays there for 30 days.",
    access: "delete",
    input: z.object({ page: z.string() }),
  },
  async ({ page }, ctx) => {
    await ctx.pages.delete(page);
    await (ctx.desk as Desk).changed(page);
  },
);
