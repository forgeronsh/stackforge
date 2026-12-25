import { action, domainError, z } from "@stackforge/sdk";

import type { ContactRow } from "../../customers/index.ts";
import type { InboxRow } from "../../desk/index.ts";
import { MessageText } from "../domain/entities/message.entity.ts";
import { CHANNELS, Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { GivenFiles } from "../domain/value-objects/ticket-ref.vo.ts";

export const openTicket = action(
  {
    name: "tickets.open",
    description:
      "Open a ticket with a customer, given by address (added when new). from: us (the default) sends them the text by mail; from: customer writes down what they asked, by phone or in person, and starts the time to reply.",
    access: "write",
    input: z.object({
      email: z.email().max(254),
      name: z.string().trim().max(120).optional(),
      company: z.string().trim().max(120).optional(),
      subject: Ticket.shape.subject,
      text: MessageText,
      from: z.enum(["us", "customer"]).default("us"),
      channel: z.enum(CHANNELS).default("email"),
      inboxId: z.string().optional(),
      assigneeId: z.string().nullable().optional(),
      files: GivenFiles,
    }),
    output: Ticket,
    cliArgs: ["email", "subject", "text"],
  },
  async (input, { modules, keeper, post, intake, person }) => {
    const [first]: InboxRow[] = await modules.desk.inboxes();
    const inboxId = input.inboxId ?? first?.id;
    if (inboxId === undefined) throw domainError("CONFLICT", "Add an inbox in the settings first.");
    await modules.desk.inbox(inboxId);
    if (input.assigneeId) await keeper.nameOf(input.assigneeId);
    const files = await post.checked(input.files);
    const contact: ContactRow = await modules.customers.writer(input);
    const ours = input.from === "us";
    const work = keeper.begin([]);
    const ticket: TicketRow = await intake.blank({
      subject: input.subject,
      inboxId,
      contactId: contact.id,
      customerId: contact.customerId,
      assigneeId: input.assigneeId === undefined && ours ? person.id : (input.assigneeId ?? null),
      channel: input.channel,
    });
    if (ours) {
      work.open(ticket);
      await post.answer(work, ticket.id, { text: input.text, files, authorId: person.id });
    } else {
      await intake.opened(work, ticket, { text: input.text, files });
    }
    const opened = work.ticket(ticket.id);
    await post.tell(
      [input.assigneeId ?? null],
      opened,
      `#${opened.number} is yours`,
      opened.subject,
    );
    await work.save();
    return opened;
  },
);
