import { action, domainError, z } from "@stackforge/sdk";

import type { Audience } from "../services/audience.service.ts";

export const remindReaders = action(
  {
    name: "readings.remind",
    description:
      "Remind those who have not read a page they were asked to read, 50 people at most. Gives how many heard of it.",
    access: "write",
    input: z.object({ reading: z.string() }),
    output: z.object({ reminded: z.int() }),
    rateLimit: { per: "person", max: 20, window: "1h" },
  },
  async ({ reading: id }, ctx) => {
    const audience = ctx.audience as Audience;
    const reading = await ctx.readings.get(id);
    if (!(await audience.pages().writes(reading.pageId)))
      throw domainError("FORBIDDEN", "Only those who write a page remind its readers.");
    const page = await audience.pages().page(reading.pageId);
    return { reminded: await audience.tell(reading, page.title, true) };
  },
);
