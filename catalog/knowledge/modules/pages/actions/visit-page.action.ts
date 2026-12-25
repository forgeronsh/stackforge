import { action, z } from "@stackforge/sdk";

import { Visit, monthOf } from "../domain/entities/visit.entity.ts";

export const visitPage = action(
  {
    name: "pages.visit",
    description: "Note that the person opened a page: it counts its readings and fills Recent.",
    access: "read",
    input: z.object({ page: z.string() }),
  },
  async ({ page }, { pages, visits, person, clock }) => {
    await pages.get(page);
    const now = clock.now();
    const month = monthOf(now);
    const id = `${page}:${person.id}:${month}`;
    const visit = await visits.find(id);
    if (visit) await visits.update(Visit.again(visit, now));
    else
      await visits.insert({ id, pageId: page, personId: person.id, month, times: 1, lastAt: now });
  },
);
