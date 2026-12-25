import { on, trigger, z } from "@stackforge/sdk";

export const followUp = trigger(
  {
    name: "deal-follow-up",
    on: on.timer({ input: z.object({ dealId: z.string() }) }),
    description: "Follow up three days after a proposal.",
  },
  async ({ dealId }, { deals, notify }) => {
    /* ... */
  },
);
