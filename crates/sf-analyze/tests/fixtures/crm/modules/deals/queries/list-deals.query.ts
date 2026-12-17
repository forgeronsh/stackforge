import { query, z } from "@stackforge/sdk";
import { Deal } from "../domain/entities/deal.entity";
import { DealStage } from "../domain/value-objects/amount.vo";

export const listDeals = query(
  {
    name: "deals.list",
    description: "List the deals of the pipeline, newest first.",
    access: "read",
    input: z.object({ stage: DealStage.optional() }),
    output: z.array(Deal),
  },
  ({ stage }, { db }) =>
    db
      .selectFrom("deals")
      .selectAll()
      .$if(stage !== undefined, (q) => q.where("stage", "=", stage!))
      .orderBy("updatedAt", "desc")
      .limit(200)
      .execute(),
);
