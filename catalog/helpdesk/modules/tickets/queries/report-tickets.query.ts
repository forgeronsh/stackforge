import { nextOpening } from "@stackforge/app-kit/hours";
import { query, z } from "@stackforge/sdk";

import type { MessageRow } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import { Report, reportOf } from "../domain/value-objects/report.vo.ts";

const DAY = 86_400_000;

export const reportTickets = query(
  {
    name: "tickets.report",
    description:
      "The figures of the last 7, 30 or 90 days, today included, beside the days before: tickets opened and solved, the middle time of the first reply in working minutes, the share of replies on time; then the labels and the replies of each person.",
    access: "read",
    input: z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30) }),
    output: z.object({
      ...Report.shape,
      labels: z.array(z.object({ labelId: z.string(), count: z.int() })),
      people: z.array(
        z.object({ personId: z.string(), replies: z.int(), onTime: z.number().nullable() }),
      ),
    }),
  },
  async ({ days }, { tickets, messages, clock, modules }) => {
    const times = await modules.desk.times();
    // Whole days on the clock of the desk: the period ends at its next midnight.
    const midnight = nextOpening(
      new Date(Math.floor(clock.now().getTime() / 60_000) * 60_000 + 1),
      {
        timeZone: times.hours?.timeZone ?? "UTC",
        week: Object.fromEntries(
          ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [
            d,
            [{ from: "00:00", to: "00:01" }],
          ]),
        ),
        closed: [],
      },
    );
    const since = new Date(midnight.getTime() - 2 * days * DAY);
    const half = new Date(midnight.getTime() - days * DAY);
    const kept = { spam: false, mergedIntoId: null };
    const opened: TicketRow[] = await tickets.list({
      where: { ...kept, openedAt: { gte: since } },
    });
    const solved: TicketRow[] = await tickets.list({
      where: { ...kept, solvedAt: { gte: since } },
    });
    const answers: MessageRow[] = await messages.list({
      where: { kind: "out", authorId: { ne: null }, at: { gte: since } },
    });
    const report = reportOf(
      {
        opened: opened.map((t) => t.openedAt),
        solved: solved.flatMap((t) => t.solvedAt ?? []),
        answers,
      },
      midnight,
      days,
    );
    const labels = new Map<string, number>();
    for (const ticket of opened.filter((t) => t.openedAt >= half))
      for (const id of ticket.labelIds) labels.set(id, (labels.get(id) ?? 0) + 1);
    const people = new Map<string, MessageRow[]>();
    for (const answer of answers.filter((a) => a.at >= half)) {
      const id = answer.authorId ?? "";
      people.set(id, [...(people.get(id) ?? []), answer]);
    }
    return {
      ...report,
      labels: [...labels]
        .map(([labelId, count]) => ({ labelId, count }))
        .sort((a, b) => b.count - a.count),
      people: [...people]
        .map(([personId, list]) => {
          const timed = list.filter((a) => a.onTime !== null);
          const good = timed.filter((a) => a.onTime).length;
          return {
            personId,
            replies: list.length,
            onTime: timed.length === 0 ? null : (good / timed.length) * 100,
          };
        })
        .sort((a, b) => b.replies - a.replies),
    };
  },
);
