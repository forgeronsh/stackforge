// What the queries share: the deals with their company, their next step and their days, the
// activity with the names of who wrote.
import { service, type Context } from "@stackforge/sdk";

import { dayIn } from "../../../shared/domain/day.ts";
import { Stage, type PipelineApi, type StageRow } from "../../pipeline/index.ts";
import type { DealLineValue, EntryLineValue } from "../domain/shapes.ts";

type StageWithLimit = StageRow & { limit: Date };

export interface Reader {
  pipeline: PipelineApi;
  today: string;
  /** The stages, with the moment before which a deal in them is not moving. */
  stages(): Promise<StageWithLimit[]>;
  deals(options: {
    where: object;
    orderBy?: Record<string, "asc" | "desc">;
    limit?: number;
  }): Promise<DealLineValue[]>;
  entries(where: object, limit: number): Promise<EntryLineValue[]>;
}

export const reader = service("reader", (ctx: Context): Reader => {
  const { deals, activity, people, clock, person } = ctx;
  const pipeline = ctx.modules["pipeline"] as PipelineApi;
  const now = clock.now();
  const stages = async () =>
    (await pipeline.stages()).map((s) => ({ ...s, limit: Stage.stalledBefore(s, now) }));
  return {
    pipeline,
    today: dayIn(now, person.timeZone),
    stages,
    async deals({ where, orderBy, limit = 1000 }) {
      const [rows, all] = await Promise.all([
        deals.list({
          where,
          orderBy: orderBy ?? { position: "asc" },
          limit,
          with: {
            company: true,
            steps: { where: { doneAt: null }, orderBy: { dueOn: "asc" }, limit: 1 },
          },
        }),
        stages(),
      ]);
      return rows.map(({ company, steps, ...deal }) => {
        const stage = all.find((s) => s.id === deal.stageId);
        const open = stage !== undefined && stage.end === null;
        return {
          ...deal,
          company: { id: deal.companyId, name: company?.name ?? "" },
          step: steps[0] ?? null,
          days: stage === undefined ? 0 : Stage.days(stage, deal.since, now),
          stalled: open && deal.since <= stage.limit,
        };
      });
    },
    async entries(where, limit) {
      const rows = await activity.list({
        where,
        orderBy: { at: "desc", id: "desc" },
        limit,
        with: { company: true },
      });
      const ids = [
        ...new Set(rows.flatMap((r) => (r.kind === "in" ? r.personIds.slice(0, 1) : []))),
      ];
      const names = new Map(
        (ids.length === 0
          ? []
          : await people.list({ where: { id: { in: ids } }, trash: "with" })
        ).map((p) => [p.id, p.name]),
      );
      return rows.map(({ company, ...entry }) => ({
        ...entry,
        company: { id: entry.companyId, name: company?.name ?? "" },
        from:
          entry.kind === "in"
            ? (names.get(entry.personIds[0] ?? "") ?? entry.sender ?? "Someone")
            : null,
      }));
    },
  };
});
