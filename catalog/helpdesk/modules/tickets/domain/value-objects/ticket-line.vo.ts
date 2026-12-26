import { vo, z } from "@stackforge/sdk";

import { CUSTOMER_TYPES } from "../../../desk/index.ts";
import { Ticket } from "../entities/ticket.entity.ts";

/** A ticket as a list shows it: who writes, for whom, when a reply is due. */
export const TicketLine = vo(
  "TicketLine",
  z.object({
    ...Ticket.pick({
      id: true,
      number: true,
      subject: true,
      inboxId: true,
      customerId: true,
      state: true,
      assigneeId: true,
      priority: true,
      labelIds: true,
      lastAt: true,
      replyDue: true,
      snoozedUntil: true,
      spam: true,
      issue: true,
    }).shape,
    from: z.string(),
    company: z.string().nullable(),
    customerType: z.enum(CUSTOMER_TYPES).nullable(),
    /** The customer wrote after this person last looked. */
    unread: z.boolean(),
  }),
);
export type TicketLineValue = z.output<typeof TicketLine>;
