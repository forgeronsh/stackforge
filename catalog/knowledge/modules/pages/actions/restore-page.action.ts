import { action, z } from "@stackforge/sdk";

import { Page } from "../domain/entities/page.entity.ts";
import type { Desk } from "../services/desk.service.ts";

export const restorePage = action(
  {
    name: "pages.restore",
    description: "Take a page out of the trash, with everything that left with it.",
    access: "delete",
    input: z.object({ page: z.string() }),
    output: Page,
  },
  async ({ page }, ctx) => {
    const back = await ctx.pages.restore(page);
    await (ctx.desk as Desk).changed(page);
    return back;
  },
);
