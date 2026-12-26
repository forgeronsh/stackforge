import { action, domainError, z } from "@stackforge/sdk";

import type { LabelRow } from "../../desk/index.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, TicketRefs } from "../domain/value-objects/ticket-ref.vo.ts";

export const updateTickets = action(
  {
    name: "tickets.update",
    description:
      "Change one ticket or up to a hundred: assigneeId (null for nobody), priority (0 none, 1 urgent, 2 high, 3 medium, 4 low), inboxId, subject, labelIds (replaces them), addLabelIds, removeLabelIds.",
    access: "write",
    input: z.object({
      tickets: TicketRefs,
      assigneeId: z.string().nullable().optional(),
      priority: Ticket.shape.priority.optional(),
      inboxId: z.string().optional(),
      subject: Ticket.shape.subject.optional(),
      labelIds: Ticket.shape.labelIds.optional(),
      addLabelIds: z.array(z.string()).max(20).default([]),
      removeLabelIds: z.array(z.string()).max(20).default([]),
    }),
    output: Changed,
  },
  async (input, { keeper, post, modules }) => {
    const all: TicketRow[] = await keeper.all(input.tickets);
    const known = new Set((await modules.desk.labels()).map((l: LabelRow) => l.id));
    if ([...(input.labelIds ?? []), ...input.addLabelIds].some((id) => !known.has(id)))
      throw domainError("NOT_FOUND", "One of these labels does not exist.");
    const me = await keeper.me();
    const who = input.assigneeId ? await keeper.nameOf(input.assigneeId) : null;
    const inbox = input.inboxId === undefined ? null : await modules.desk.inbox(input.inboxId);
    const work = keeper.begin(all);
    const given: TicketRow[] = [];
    for (const ticket of all) {
      const labels = new Set([...(input.labelIds ?? ticket.labelIds), ...input.addLabelIds]);
      for (const id of input.removeLabelIds) labels.delete(id);
      const next = Ticket.create({
        ...ticket,
        assigneeId: input.assigneeId === undefined ? ticket.assigneeId : input.assigneeId,
        priority: input.priority ?? ticket.priority,
        inboxId: input.inboxId ?? ticket.inboxId,
        subject: input.subject ?? ticket.subject,
        labelIds: [...labels],
      });
      work.set(next);
      if (next.assigneeId !== ticket.assigneeId) {
        if (who === null) work.event(ticket.id, `Given back to the queue by ${me}`);
        else {
          given.push(ticket);
          work.event(ticket.id, who === me ? `Taken by ${me}` : `Assigned to ${who} by ${me}`);
        }
      }
      if (inbox !== null && next.inboxId !== ticket.inboxId)
        work.event(ticket.id, `Moved to ${inbox.name} by ${me}`);
    }
    const [one] = given;
    // Ten tickets given at once are one notification.
    if (one !== undefined && input.assigneeId)
      await post.tell(
        [input.assigneeId],
        one,
        given.length === 1 ? `#${one.number} is yours` : `${given.length} tickets are yours`,
        one.subject,
      );
    return { change: await work.save(), numbers: all.map((t) => t.number) };
  },
);
