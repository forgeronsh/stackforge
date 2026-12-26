import { action, domainError, z } from "@stackforge/sdk";

import { MessageText, type MessageRow } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import { Changed, GivenFiles, TicketRef } from "../domain/value-objects/ticket-ref.vo.ts";

export const sideChat = action(
  {
    name: "tickets.sideChat",
    description:
      "Ask someone outside the ticket; the customer never sees it. Start one with an address or a person of the Organization, go on with one by its sideId.",
    access: "write",
    input: z.object({
      ticket: TicketRef,
      text: MessageText,
      files: GivenFiles,
      sideId: z.string().optional(),
      to: z
        .union([
          z.object({ personId: z.string() }),
          z.object({ email: z.email().max(254), name: z.string().trim().max(120).optional() }),
        ])
        .optional(),
    }),
    output: Changed,
    cliArgs: ["ticket", "text"],
  },
  async (input, { keeper, post, messages, person, ids }) => {
    const ticket: TicketRow = await keeper.find(input.ticket);
    const files = await post.checked(input.files);
    let side: MessageRow["side"] = null;
    if (input.sideId !== undefined) {
      const known: MessageRow[] = await messages.list({
        where: { ticketId: ticket.id, kind: "side" },
      });
      side = known.find((m) => m.side?.id === input.sideId)?.side ?? null;
      if (side === null) throw domainError("NOT_FOUND", "This side chat is not in the ticket.");
    } else if (input.to === undefined) {
      throw domainError("INVALID_INPUT", "Say who the side chat is with.");
    } else if ("personId" in input.to) {
      const { personId } = input.to;
      side = { id: ids.next("sd"), name: await keeper.nameOf(personId), email: null, personId };
    } else {
      const { email, name } = input.to;
      side = { id: ids.next("sd"), name: name || email, email, personId: null };
    }
    const work = keeper.begin([ticket]);
    await post.aside(work, ticket.id, side, { text: input.text, files, authorId: person.id });
    // A member answers in the app: the other side hears about it, whoever writes.
    if (side.personId !== null) {
      await post.tell(
        side.personId === person.id ? [ticket.assigneeId] : [side.personId],
        ticket,
        `${await keeper.me()} writes to you about #${ticket.number}`,
        input.text,
      );
    }
    return { change: await work.save(), numbers: [ticket.number] };
  },
);
