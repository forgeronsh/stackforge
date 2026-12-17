import { schedule, z } from "@stackforge/sdk";

export const followUp = schedule(
  {
    name: "deal-follow-up",
    description: "Follow up three days after a proposal.",
    input: z.object({ dealId: z.string() }),
  },
  async ({ dealId }, { deals, notify }) => {
    /* ... */
  },
);
