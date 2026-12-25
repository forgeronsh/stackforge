import { action, z } from "@stackforge/sdk";

import { subjectsOf } from "../../../shared/access.ts";
import type { Audience } from "../services/audience.service.ts";

export const markRead = action(
  {
    name: "readings.markRead",
    description: "Say that the person has read a page they were asked to read.",
    access: "read",
    input: z.object({ page: z.string() }),
  },
  async ({ page }, ctx) => {
    const { readings, receipts, person, clock, ids } = ctx;
    const asked = await readings.list({
      where: {
        pageId: page,
        subject: { in: subjectsOf(person) },
        receipts: { none: { personId: person.id } },
      },
    });
    await receipts.insertMany(
      asked.map(({ id }) => ({
        id: ids.next("rc"),
        readingId: id,
        personId: person.id,
        readAt: clock.now(),
      })),
    );
    await (ctx.audience as Audience).pages().changed(page);
  },
);
