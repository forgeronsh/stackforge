import { schedule, z } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import type { Deliver } from "../services/deliver.service.ts";

/** Runs for the app, not for who asks: they do not open the page, and learn nothing of it. */
export const tellAccess = schedule(
  {
    name: "tell-access",
    description: "Tells the owner of a page that someone asks to open it.",
    input: z.object({ pageId: z.string(), personId: z.string() }),
  },
  async ({ pageId, personId }, ctx) => {
    const pages = ctx.modules.pages as ReturnType<(typeof pagesApi)["create"]>;
    const [page] = await pages.some([pageId]);
    if (!page) return;
    const { ownerId } = page;
    const asked = await ctx.notices.count({
      ...{ pageId, personId: ownerId, actorId: personId, kind: "access", doneAt: null },
    });
    if (asked === 0)
      await (ctx.deliver as Deliver)({ pageId, actorId: personId, text: "" }, [
        [ownerId, "access"],
      ]);
  },
);
