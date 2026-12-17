import { action, z } from "@stackforge/sdk";
import fs from "node:fs";
import { things } from "../../stray/data/tables/things.table";

const verb = "archive";

export const archiveDeal = action(
  {
    name: `deals.${verb}`,
    access: "approve",
    input: z.object({ dealId: z.string() }),
  },
  async ({ dealId }, { mail, events, authorize, db }) => {
    authorize("deal.archive", dealId);
    events.emit("deal.archived", { dealId });
    await db.selectFrom("companies").selectAll().execute();
    const mod = await import(`./${verb}.helper`);
    return mod;
  },
);
