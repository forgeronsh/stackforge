import { action, z } from "@stackforge/sdk";

import type { ContactRow } from "../../customers/index.ts";
import { MessageText } from "../domain/entities/message.entity.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, GivenFiles, TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const receiveMessage = action(
  {
    name: "tickets.receive",
    description:
      "Write down what the customer answered, by phone or in a mail read elsewhere: the ticket opens again and the time to reply starts.",
    access: "write",
    input: z.object({ ticket: TicketRef, text: MessageText, files: GivenFiles }),
    output: Changed,
    cliArgs: ["ticket", "text"],
  },
  async (input, { keeper, post, rulebook, modules, clock }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    const files = await post.checked(input.files);
    const now = clock.now();
    const work = keeper.begin([ticket]);
    work.set(Ticket.asked(ticket, now, await post.due(ticket.customerId, now)));
    work.say(ticket.id, { kind: "in", text: input.text, files });
    await rulebook.heard(work, ticket.id, "wrote", input.text);
    const contact: ContactRow = await modules.customers.contact(ticket.contactId);
    await post.tell(
      [ticket.assigneeId],
      ticket,
      `${contact.name} wrote back on #${ticket.number}`,
      input.text,
    );
    return { change: await work.save(), numbers: [ticket.number] };
  },
);
