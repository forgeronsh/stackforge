import { action, z } from "@stackforge/sdk";

import { tellAccess } from "../jobs/tell-access.job.ts";

export const askAccess = action(
  {
    name: "inbox.askAccess",
    description:
      "Ask the owner of a page for the right to open it. The answer is the same whether the page exists or not.",
    access: "read",
    input: z.object({ page: z.string().max(100) }),
    rateLimit: { per: "person", max: 10, window: "1h" },
  },
  async ({ page }, { timers, clock, person }) => {
    const asked = { pageId: page, personId: person.id };
    await timers.set(tellAccess, clock.now(), asked, { key: `${page}:${person.id}` });
  },
);
