import { query, z } from "@stackforge/sdk";

import { Page } from "../domain/entities/page.entity.ts";

export const recentPages = query(
  {
    name: "pages.recent",
    description: "The pages the person read last, the latest first.",
    access: "read",
    input: z.object({ limit: z.int().min(1).max(20).default(6) }),
    output: z.array(Page),
  },
  async ({ limit }, { visits, person }) => {
    const read = await visits.list({
      where: { personId: person.id },
      orderBy: { lastAt: "desc" },
      with: { page: true },
      // A page read this month and the one before has two lines.
      limit: limit * 2,
    });
    const found = new Map<string, z.output<typeof Page>>();
    for (const { page } of read) if (page && !found.has(page.id)) found.set(page.id, page);
    return [...found.values()].slice(0, limit);
  },
);
