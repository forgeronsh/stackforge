import { query, z } from "@stackforge/sdk";

import { CUSTOMER_TYPES } from "../../desk/index.ts";
import { TICKET_STATES, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { TicketLine, type TicketLineValue } from "../domain/value-objects/ticket-line.vo.ts";

const Counts = z.record(z.enum(TICKET_STATES), z.int());

export const listTickets = query(
  {
    name: "tickets.list",
    description:
      'The tickets of a view, those whose reply is due first at the top. assignee: "me", "none" or a person id; state is open (to answer), waiting (for the customer), snoozed or solved. counts says how many tickets of the view are in each state.',
    access: "read",
    input: z.object({
      state: z.enum(TICKET_STATES).default("open"),
      assignee: z.string().optional(),
      inboxId: z.string().optional(),
      customerId: z.string().optional(),
      labelIds: z.array(z.string()).max(20).default([]),
      customerType: z.enum(CUSTOMER_TYPES).optional(),
      unread: z.boolean().default(false),
      limit: z.int().min(1).max(500).default(200),
    }),
    output: z.object({ tickets: z.array(TicketLine), counts: Counts }),
  },
  async (input, { tickets, lister, modules, person }) => {
    const view = {
      mergedIntoId: null,
      ...(input.assignee === undefined
        ? {}
        : {
            assigneeId:
              input.assignee === "me"
                ? person.id
                : input.assignee === "none"
                  ? null
                  : input.assignee,
          }),
      ...(input.inboxId === undefined ? {} : { inboxId: input.inboxId }),
      ...(input.customerId === undefined ? {} : { customerId: input.customerId }),
    };
    const kept = {
      ...view,
      state: input.state,
      ...(input.labelIds.length === 0 ? {} : { labelIds: { hasAny: input.labelIds } }),
      ...(input.customerType === undefined
        ? {}
        : { customerId: { in: await modules.customers.ofType(input.customerType) } }),
    };
    const due: TicketRow[] = await tickets.list({
      where: { AND: [kept, { replyDue: { ne: null } }] },
      orderBy: { replyDue: "asc", number: "asc" },
      limit: input.limit,
    });
    const rest: TicketRow[] = await tickets.list({
      where: { AND: [kept, { replyDue: null }] },
      orderBy: { lastAt: "desc", number: "desc" },
      limit: input.limit,
    });
    const rows = [...due, ...rest].slice(0, input.limit);
    const lines: TicketLineValue[] = await lister.lines(rows);
    const tally: { state: string; count: number }[] = await tickets.aggregate({
      by: ["state"],
      count: true,
      where: view,
    });
    const counts = Object.fromEntries(
      TICKET_STATES.map((s) => [s, tally.find((x) => x.state === s)?.count ?? 0]),
    );
    return { tickets: input.unread ? lines.filter((l) => l.unread) : lines, counts };
  },
);
