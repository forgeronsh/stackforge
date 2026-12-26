import { query, z } from "@stackforge/sdk";

import { Filters } from "../../../shared/domain/filters.ts";
import { dealsWhere } from "../domain/conditions.ts";
import { DealLine } from "../domain/shapes.ts";
import type { Reader } from "../services/reader.service.ts";

const MOST = 1000;

export const listDeals = query(
  {
    name: "records.deals",
    description:
      "The deals in the order of the board, with their company, their next step and the days in their stage: the open ones, and those closed in the last 90 days (all of them when a filter names a closed stage). Filters: owner, stage, company, source, close (late, month, next, later, none), activity (moving, stalled); none is nobody. At most 1,000: more says that some are left out.",
    access: "read",
    input: z.object({ filters: Filters.default([]) }),
    output: z.object({ rows: z.array(DealLine), more: z.boolean() }),
  },
  async ({ filters }, ctx) => {
    const reader = ctx.reader as Reader;
    const { today } = reader;
    const where = dealsWhere(filters, { stages: await reader.stages(), today });
    const rows = await reader.deals({ where, limit: MOST });
    return { rows, more: rows.length === MOST && (await ctx.deals.count(where)) > MOST };
  },
);
