import { on, trigger } from "@stackforge/sdk";
import { dealStale } from "../messages/deal-stale.message";

export const remindStale = trigger(
  {
    name: "remind-stale",
    on: on.cron("0 8 * * 1-5", { timezone: "Europe/Paris" }),
    description: "Remind owners of deals untouched for 14 days.",
  },
  async ({ step }, { deals, notify, clock }) => {
    const stale = await step("find", () =>
      deals.list({ stage: "proposal", updatedBefore: clock.daysAgo(14) }),
    );
    for (const deal of stale)
      await step(`remind-${deal.id}`, () => notify(deal.ownerId, dealStale, { deal }));
  },
);
