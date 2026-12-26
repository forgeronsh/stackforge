import { action, domainError, z } from "@stackforge/sdk";

import { Page } from "../domain/entities/page.entity.ts";
import { Space } from "../../spaces/index.ts";
import type { Desk } from "../services/desk.service.ts";

export const publishPage = action(
  {
    name: "pages.publish",
    description:
      "Show a draft to everyone who opens its space. Where a second person says yes, this asks the owner of the space (status `review`); the owner publishes it by the same action.",
    access: "write",
    input: z.object({ page: z.string() }),
    output: Page,
    emits: ["page.told"],
  },
  async ({ page: id }, ctx) => {
    const { pages, person } = ctx;
    const desk = ctx.desk as Desk;
    const page = await desk.governed(id);
    const space = await desk.spaceOf(page);
    if (space === null)
      throw domainError(
        "CONFLICT",
        "Move this page to a space first: a private page is only yours.",
      );
    if (page.status === "published") return page;
    const asks = Space.asksFirst(space, person.id);
    if (asks && page.status === "review") return page;
    const after = await pages.patch(
      id,
      asks
        ? { status: "review", requestedBy: person.id }
        : { status: "published", requestedBy: null },
    );
    if (asks) desk.tell("asked", id, [space.ownerId]);
    else if (page.requestedBy !== null) desk.tell("approved", id, [page.requestedBy]);
    await desk.changed(id);
    return after;
  },
);
