import { handler } from "@stackforge/sdk";

import type { Deliver } from "../services/deliver.service.ts";

/** A page to approve is already in the Inbox of the owner of its space: `inbox.list` reads it. */
export const onPageTold = handler(
  { name: "inbox-on-page-told", event: "page.told", mode: "queue" },
  async (payload, ctx) => {
    const told = payload as {
      kind: "mention" | "shared" | "asked" | "approved" | "returned";
      pageId: string;
      actorId: string;
      personIds: string[];
      text: string;
    };
    const { kind } = told;
    if (kind === "asked") return;
    await (ctx.deliver as Deliver)(
      told,
      told.personIds.map((id) => [id, kind] as const),
    );
  },
);
