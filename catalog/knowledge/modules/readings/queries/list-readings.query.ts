import { query, z } from "@stackforge/sdk";

import { subjectsOf } from "../../../shared/access.ts";
import { Reading } from "../domain/entities/reading.entity.ts";
import type { Audience } from "../services/audience.service.ts";

export const listReadings = query(
  {
    name: "readings.list",
    description:
      "Who is asked to read a page. `mine` says that the person still has to; those who write the page also get how many have read it (`done`, out of `of`; null for everyone) and who has not (`left`, 50 at most).",
    access: "read",
    input: z.object({ page: z.string() }),
    output: z.array(
      z.object({
        reading: Reading,
        mine: z.boolean(),
        done: z.int(),
        of: z.int().nullable(),
        left: z.array(z.string()),
      }),
    ),
  },
  async ({ page }, ctx) => {
    const { readings, receipts, person } = ctx;
    const audience = ctx.audience as Audience;
    const writes = await audience.pages().writes(page);
    const mine = subjectsOf(person);
    const rows = await readings.list({ where: { pageId: page }, orderBy: { askedAt: "asc" } });
    const shown = writes ? rows : rows.filter((r) => mine.includes(r.subject));
    return Promise.all(
      shown.map(async (reading) => {
        const where = { readingId: reading.id };
        const read = await receipts.count({ ...where, personId: person.id });
        return {
          reading,
          mine: mine.includes(reading.subject) && read === 0,
          done: writes ? await receipts.count(where) : 0,
          of: writes ? await audience.size(reading.subject) : null,
          left: writes ? await audience.left(reading) : [],
        };
      }),
    );
  },
);
