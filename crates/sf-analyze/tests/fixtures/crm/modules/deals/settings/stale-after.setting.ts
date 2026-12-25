import { setting, z } from "@stackforge/sdk";

export const staleAfter = setting({
  name: "deals.stale-after",
  label: "Days before a deal is stale",
  scope: "team",
  schema: z.number().int().min(1).default(14),
});
