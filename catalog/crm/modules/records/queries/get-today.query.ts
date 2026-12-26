import { query, z } from "@stackforge/sdk";

import { firstDay, quarterOf } from "../../../shared/domain/day.ts";
import { stalledWhere } from "../domain/conditions.ts";
import { DealLine, EntryLine, Named, StepLine } from "../domain/shapes.ts";
import type { Reader } from "../services/reader.service.ts";

export const getToday = query(
  {
    name: "records.today",
    description:
      "What waits for the person who asks: the emails without an answer, their next steps by day (late ones first), and for the team what is won this quarter against the target, and the deals that are not moving.",
    access: "read",
    input: z.object({}),
    output: z.object({
      today: z.string(),
      waiting: z.array(EntryLine.extend({ deal: Named.nullable() })),
      steps: z.array(StepLine),
      won: z.number(),
      target: z.number().nullable(),
      stalled: z.array(DealLine),
      stalledCount: z.int(),
      /** Whether the CRM holds nothing yet. */
      empty: z.boolean(),
    }),
  },
  async (_input, ctx) => {
    const { steps, deals, companies, person } = ctx;
    const reader = ctx.reader as Reader;
    const { today } = reader;
    const stages = await reader.stages();
    const wonIds = stages.filter((s) => s.end === "won").map((s) => s.id);
    const quarter = quarterOf(today);
    const idle = stalledWhere(stages);
    const [entries, mine, [sum], target, stalled, stalledCount, known] = await Promise.all([
      reader.entries({ waiting: true }, 50),
      steps.list({
        where: { ownerId: person.id, doneAt: null },
        orderBy: { dueOn: "asc", id: "asc" },
        limit: 200,
        with: { company: true, deal: true },
      }),
      deals.aggregate({
        where: { stageId: { in: wonIds }, closedOn: { gte: firstDay(quarter) } },
        sum: ["value"],
      }),
      reader.pipeline.target(quarter),
      reader.deals({ where: idle, orderBy: { since: "asc" }, limit: 8 }),
      deals.count(idle),
      companies.list({ limit: 1 }),
    ]);
    const about = [...new Set(entries.flatMap((e) => e.dealId ?? []))];
    const names = new Map(
      (about.length === 0 ? [] : await deals.list({ where: { id: { in: about } } })).map((d) => [
        d.id,
        { id: d.id, name: d.name },
      ]),
    );
    return {
      today,
      waiting: entries.map((e) => ({ ...e, deal: names.get(e.dealId ?? "") ?? null })),
      steps: mine.map(({ company, deal, ...step }) => ({
        ...step,
        company: { id: step.companyId, name: company?.name ?? "" },
        deal: deal === null ? null : { id: deal.id, name: deal.name },
      })),
      won: Number(sum?.sum.value ?? 0),
      target,
      stalled,
      stalledCount,
      empty: known.length === 0,
    };
  },
);
