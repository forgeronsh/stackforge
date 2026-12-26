import { entity, z } from "@stackforge/sdk";

import { Ticket, type TicketRow } from "./ticket.entity.ts";

/** One change a person made, with what it takes to undo it. */
const ChangeSchema = z.object({
  id: z.string(),
  personId: z.string(),
  at: z.date(),
  /** The tickets as they were. */
  before: z.array(Ticket),
  /** The messages it added, and those it took from another ticket. */
  messageIds: z.array(z.string()),
  moved: z.array(z.object({ id: z.string(), ticketId: z.string() })),
});

export type ChangeRow = Readonly<z.output<typeof ChangeSchema>>;

export const Change = entity("Change", ChangeSchema, {
  /** The tickets someone changed again since: they cannot go back. */
  overtaken: (change, now: readonly TicketRow[]): TicketRow[] =>
    now.filter((t) => t.rev !== (change.before.find((b) => b.id === t.id)?.rev ?? -1) + 1),
});
