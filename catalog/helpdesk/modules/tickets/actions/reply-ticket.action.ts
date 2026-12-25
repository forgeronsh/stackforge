import { action, z } from "@stackforge/sdk";

import { MessageText } from "../domain/entities/message.entity.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, GivenFiles, TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const replyTicket = action(
  {
    name: "tickets.reply",
    description:
      "Answer the customer by mail. It leaves ten seconds later, so that tickets.undo can call it back, or at sendAt. solve: true solves the ticket with it. The signature of the inbox is added.",
    access: "write",
    input: z.object({
      ticket: TicketRef,
      text: MessageText,
      files: GivenFiles,
      solve: z.boolean().default(false),
      sendAt: z.date().optional(),
      /** The saved reply it started from, to count its use. */
      savedReplyId: z.string().optional(),
    }),
    output: Changed,
    cliArgs: ["ticket", "text"],
  },
  async (input, { keeper, post, modules, person, clock }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    const files = await post.checked(input.files);
    const work = keeper.begin([ticket]);
    // Who answers a ticket nobody has takes it.
    if (ticket.assigneeId === null) work.set({ ...ticket, assigneeId: person.id });
    await post.answer(work, ticket.id, {
      text: input.text,
      files,
      sendAt: input.sendAt,
      authorId: person.id,
    });
    if (input.solve) {
      work.set(Ticket.solve(work.ticket(ticket.id), clock.now()));
      work.event(ticket.id, `Solved by ${await keeper.me()}`);
    }
    if (input.savedReplyId !== undefined) await modules.desk.use(input.savedReplyId);
    return { change: await work.save(), numbers: [ticket.number] };
  },
);
