import { action, domainError, z } from "@stackforge/sdk";

import { Page } from "../domain/entities/page.entity.ts";
import { Space } from "../../spaces/index.ts";
import type { Desk } from "../services/desk.service.ts";

export const verifyPage = action(
  {
    name: "pages.verify",
    description:
      "Vouch for a published page: what it says is right today. The space says after how many months it is checked again. For the owner of the page or of the space. `on` false takes it back.",
    access: "write",
    input: z.object({ page: z.string(), on: z.boolean().default(true) }),
    output: Page,
  },
  async ({ page: id, on }, ctx) => {
    const { pages, clock, person } = ctx;
    const desk = ctx.desk as Desk;
    const page = await desk.writable(id);
    const space = await desk.spaceOf(page);
    if (space === null || page.status !== "published")
      throw domainError("CONFLICT", "Publish the page first: only its readers need to trust it.");
    if (page.ownerId !== person.id && space.ownerId !== person.id)
      throw domainError("FORBIDDEN", "Only the owner of the page vouches for it.");
    const after = await pages.patch(
      id,
      on
        ? { verifiedBy: person.id, verifiedUntil: Space.verifiedUntil(space, clock.now()) }
        : { verifiedBy: null, verifiedUntil: null },
    );
    await desk.changed(id);
    return after;
  },
);
