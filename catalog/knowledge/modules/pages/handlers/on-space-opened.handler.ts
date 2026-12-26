import { handler } from "@stackforge/sdk";

import type { Desk } from "../services/desk.service.ts";

/** Someone may have lost the space: the texts open on a screen ask again who reads them. */
export const onSpaceOpened = handler(
  { name: "pages-on-space-opened", event: "space.opened", mode: "queue" },
  async (payload, ctx) => {
    const { spaceId } = payload as { spaceId: string };
    await (ctx.desk as Desk).recheck({ page: { spaceId } });
  },
);
