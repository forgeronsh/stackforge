import { action, z } from "@stackforge/sdk";

import type { Audience } from "../services/audience.service.ts";

export const stopReading = action(
  {
    name: "readings.stop",
    description: "Stop asking people to read a page. Who had read it is forgotten.",
    access: "write",
    input: z.object({ reading: z.string() }),
  },
  async ({ reading }, ctx) => {
    const { pageId } = await ctx.readings.get(reading);
    await ctx.readings.delete(reading);
    await (ctx.audience as Audience).pages().changed(pageId);
  },
);
