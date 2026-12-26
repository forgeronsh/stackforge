import { query, z } from "@stackforge/sdk";

const DAY = 86_400_000;

export const ticketsByCustomer = query(
  {
    name: "tickets.byCustomer",
    description:
      "For each customer: tickets still to answer, tickets in all, when they last wrote, and the share of answers of the last 90 days that came in time (null without an answer).",
    access: "read",
    input: z.object({ customerId: z.string().optional() }),
    output: z.array(
      z.object({
        customerId: z.string(),
        open: z.int(),
        total: z.int(),
        lastAt: z.date().nullable(),
        onTime: z.number().nullable(),
      }),
    ),
  },
  async ({ customerId }, { tickets, messages, clock }) => {
    const one = customerId === undefined ? { ne: null } : customerId;
    const where = { customerId: one, spam: false, mergedIntoId: null };
    const all: { customerId: string; count: number; max: { lastAt: unknown } }[] =
      await tickets.aggregate({ by: ["customerId"], count: true, max: ["lastAt"], where });
    const open: { customerId: string; count: number }[] = await tickets.aggregate({
      by: ["customerId"],
      count: true,
      where: { ...where, state: "open" },
    });
    const since = new Date(clock.now().getTime() - 90 * DAY);
    const answers: { customerId: string; onTime: boolean; count: number }[] =
      await messages.aggregate({
        by: ["customerId", "onTime"],
        count: true,
        where: { kind: "out", customerId: one, onTime: { ne: null }, at: { gte: since } },
      });
    return all.map((c) => {
      const mine = answers.filter((a) => a.customerId === c.customerId);
      const total = mine.reduce((sum, a) => sum + a.count, 0);
      const good = mine.filter((a) => a.onTime).reduce((sum, a) => sum + a.count, 0);
      return {
        customerId: c.customerId,
        open: open.find((o) => o.customerId === c.customerId)?.count ?? 0,
        total: c.count,
        lastAt: c.max.lastAt === null ? null : new Date(c.max.lastAt as string),
        onTime: total === 0 ? null : good / total,
      };
    });
  },
);
