import { query, z } from "@stackforge/sdk";

import { firstDay, monthsOf, quarterOf } from "../../../shared/domain/day.ts";
import type { Reader } from "../services/reader.service.ts";

const Part = z.object({ id: z.string().nullable(), count: z.int(), value: z.number() });

export const getReports = query(
  {
    name: "records.reports",
    description:
      "Figures of this quarter or of this year: what is won each month against the target, the share of the deals that ended which were won, why the others were lost; and of the open deals, now: what is expected (value by the odds of the stage), by stage and by owner.",
    access: "read",
    input: z.object({ range: z.enum(["quarter", "year"]).default("quarter") }),
    output: z.object({
      months: z.array(z.object({ id: z.string(), won: z.number(), target: z.number().nullable() })),
      won: z.object({ count: z.int(), value: z.number() }),
      lost: z.int(),
      open: z.int(),
      expected: z.number(),
      byStage: z.array(Part),
      byOwner: z.array(Part),
      reasons: z.array(z.object({ reason: z.string(), count: z.int() })),
    }),
  },
  async ({ range }, ctx) => {
    const { deals } = ctx;
    const reader = ctx.reader as Reader;
    const { pipeline, today } = reader;
    const stages = await reader.stages();
    const ids = (end: "won" | "lost" | null) =>
      ({ in: stages.filter((s) => s.end === end).map((s) => s.id) }) as const;
    const period = range === "quarter" ? quarterOf(today) : today.slice(0, 4);
    const closedOn = { gte: firstDay(period) };
    const [days, lost, stage, owner] = await Promise.all([
      deals.aggregate({
        by: ["closedOn"],
        where: { stageId: ids("won"), closedOn },
        sum: ["value"],
        count: true,
      }),
      deals.aggregate({ by: ["reason"], where: { stageId: ids("lost"), closedOn }, count: true }),
      deals.aggregate({
        by: ["stageId"],
        where: { stageId: ids(null) },
        sum: ["value"],
        count: true,
      }),
      deals.aggregate({
        by: ["ownerId"],
        where: { stageId: ids(null) },
        sum: ["value"],
        count: true,
      }),
    ]);
    const months = await Promise.all(
      monthsOf(period).map(async (id) => {
        const target = await pipeline.target(quarterOf(`${id}-01`));
        const inMonth = days.filter((d) => String(d.closedOn).startsWith(id));
        return {
          id,
          won: inMonth.reduce((n, d) => n + Number(d.sum.value), 0),
          target: target === null ? null : target / 3,
        };
      }),
    );
    const part = (field: string) => (r: Record<string, any>) => ({
      id: r[field] as string | null,
      count: Number(r["count"]),
      value: Number(r["sum"].value),
    });
    const byStage = stage.map(part("stageId"));
    const odds = new Map(stages.map((s) => [s.id, s.odds / 100]));
    return {
      months,
      won: {
        count: days.reduce((n, d) => n + Number(d.count), 0),
        value: days.reduce((n, d) => n + Number(d.sum.value), 0),
      },
      lost: lost.reduce((n, r) => n + Number(r.count), 0),
      open: byStage.reduce((n, s) => n + s.count, 0),
      expected: byStage.reduce((n, s) => n + s.value * (odds.get(s.id ?? "") ?? 0), 0),
      byStage,
      byOwner: owner.map(part("ownerId")).sort((a, b) => b.value - a.value),
      reasons: lost
        .map((r) => ({ reason: String(r.reason ?? "No reason given"), count: Number(r.count) }))
        .sort((a, b) => b.count - a.count),
    };
  },
);
