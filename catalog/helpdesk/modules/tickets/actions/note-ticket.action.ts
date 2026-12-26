import { action, z } from "@stackforge/sdk";

import { MessageText } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, GivenFiles, TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const noteTicket = action(
  {
    name: "tickets.note",
    description:
      "Leave a note only the team sees. mentionIds are the people to call in: they get a notification.",
    access: "write",
    input: z.object({
      ticket: TicketRef,
      text: MessageText,
      files: GivenFiles,
      mentionIds: z.array(z.string()).max(20).default([]),
    }),
    output: Changed,
    cliArgs: ["ticket", "text"],
  },
  async (input, { keeper, post, person }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    for (const id of input.mentionIds) await keeper.nameOf(id);
    const files = await post.checked(input.files);
    const work = keeper.begin([ticket]);
    work.say(ticket.id, {
      kind: "note",
      authorId: person.id,
      text: input.text,
      files,
      mentionIds: input.mentionIds,
    });
    await post.tell(
      input.mentionIds,
      ticket,
      `${await keeper.me()} calls you in on #${ticket.number}`,
      input.text,
    );
    return { change: await work.save(), numbers: [ticket.number] };
  },
);
