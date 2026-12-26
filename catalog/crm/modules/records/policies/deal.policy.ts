import { policy } from "@stackforge/sdk";

import { mayChangeDeal, type ChangeDeals } from "../../../shared/domain/rights.ts";

/** Who changes a deal: what the settings say, a manager always. */
export const dealPolicy = policy("deal", {
  change: ({ person }, { ownerId, rule }: { ownerId: string | null; rule: ChangeDeals }) =>
    mayChangeDeal({ id: person.id, manager: person.has("manage") }, rule, ownerId),
});
