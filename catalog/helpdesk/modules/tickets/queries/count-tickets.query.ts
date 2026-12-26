import { query, z } from "@stackforge/sdk";

export const countTickets = query(
  {
    name: "tickets.counts",
    description: "How many open tickets are the person's, and how many are nobody's yet.",
    access: "read",
    input: z.object({}),
    output: z.object({ mine: z.int(), unassigned: z.int() }),
  },
  async (_input, { tickets, person }) => ({
    mine: await tickets.count({ state: "open", assigneeId: person.id }),
    unassigned: await tickets.count({ state: "open", assigneeId: null }),
  }),
);
