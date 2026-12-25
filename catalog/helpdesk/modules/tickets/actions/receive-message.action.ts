import { action, z } from "@stackforge/sdk";

import { MessageText } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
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
  async (input, { keeper, post, intake }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    const files = await post.checked(input.files);
    const work = keeper.begin([ticket]);
    await intake.wrote(work, ticket.id, { text: input.text, files });
    return { change: await work.save(), numbers: [ticket.number] };
  },
);
