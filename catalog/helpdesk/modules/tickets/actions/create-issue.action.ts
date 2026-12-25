import { action, z } from "@stackforge/sdk";

import { fileIssue } from "../../../bridges/tasks.consume.ts";
import type { MessageRow } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const createIssue = action(
  {
    name: "tickets.createIssue",
    description:
      "File the ticket as an issue in a team of Tasks, given by its key (OPS), with the person's rights in Tasks. The last message of the customer is its description.",
    access: "write",
    input: z.object({
      ticket: TicketRef,
      team: z.string().trim().min(1).max(10),
      title: z.string().trim().min(1).max(500).optional(),
    }),
    output: Changed.extend({ key: z.string() }),
    cliArgs: ["ticket", "team"],
  },
  async (input, { keeper, messages, bridges }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    const [last]: MessageRow[] = await messages.list({
      where: { ticketId: ticket.id, kind: "in" },
      orderBy: { at: "desc" },
      limit: 1,
    });
    const { key, title } = await bridges.call(fileIssue, {
      team: input.team,
      title: input.title ?? ticket.subject,
      ...(last === undefined ? {} : { description: last.text }),
      from: { label: `Helpdesk #${ticket.number}`, ref: String(ticket.number) },
    });
    const work = keeper.begin([ticket]);
    work.set({ ...ticket, issue: { key, title } });
    work.event(ticket.id, `${key} created in Tasks by ${await keeper.me()}`);
    return { change: await work.save(), numbers: [ticket.number], key };
  },
);
