import { action, z } from "@stackforge/sdk";

import { Page } from "../domain/entities/page.entity.ts";
import type { Desk } from "../services/desk.service.ts";

export const unpublishPage = action(
  {
    name: "pages.unpublish",
    description:
      "Make a page a draft again: only those who write in its space see it. For a page waiting for a yes, this takes the request back, or sends it back to who asked, with a `note`.",
    access: "write",
    input: z.object({ page: z.string(), note: z.string().trim().max(500).default("") }),
    output: Page,
    emits: ["page.told"],
  },
  async ({ page: id, note }, ctx) => {
    const desk = ctx.desk as Desk;
    const page = await desk.governed(id);
    if (page.status === "draft") return page;
    const { status, requestedBy, verifiedBy, verifiedUntil } = Page.unpublished(page);
    const after = await ctx.pages.patch(id, { status, requestedBy, verifiedBy, verifiedUntil });
    if (page.requestedBy !== null) desk.tell("returned", id, [page.requestedBy], note);
    await desk.recheck({ pageId: id });
    await desk.changed(id);
    return after;
  },
);
