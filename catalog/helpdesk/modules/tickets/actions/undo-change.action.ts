import { action, domainError, z } from "@stackforge/sdk";

import { Change, type ChangeRow } from "../domain/entities/change.entity.ts";
import { Message, type MessageRow } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";

export const undoChange = action(
  {
    name: "tickets.undo",
    description:
      "Undo a change by the id it gave back: the tickets are as they were and a reply that has not left yet is called back. Refused once the reply left or someone changed the ticket since.",
    access: "write",
    input: z.object({ change: z.string() }),
    output: z.object({ numbers: z.array(z.int()) }),
    cliArgs: ["change"],
  },
  async ({ change: id }, { changes, tickets, messages, post, person, realtime }) => {
    const change: ChangeRow = await changes.get(id);
    if (change.personId !== person.id)
      throw domainError("FORBIDDEN", "Only the person who made a change undoes it.");
    const list = <T>(table: { list(o: object): Promise<T[]> }, ids: string[]): Promise<T[]> =>
      ids.length === 0 ? Promise.resolve([]) : table.list({ where: { id: { in: ids } } });
    const now: TicketRow[] = await list(
      tickets,
      change.before.map((t) => t.id),
    );
    const [late] = Change.overtaken(change, now);
    if (late !== undefined || now.length === 0)
      throw domainError("CONFLICT", `#${late?.number ?? ""} changed since: it stays as it is.`);
    const added: MessageRow[] = await list(messages, change.messageIds);
    if (added.some((m) => m.sentAt !== null))
      throw domainError("CONFLICT", "The mail already left: it cannot be called back.");
    for (const message of added) if (Message.pending(message)) await post.callBack(message);
    if (added.length > 0) await messages.deleteMany({ where: { id: { in: change.messageIds } } });
    for (const { id: messageId, ticketId } of change.moved)
      await messages.patch(messageId, { ticketId });
    for (const before of change.before) {
      const rev = now.find((t) => t.id === before.id)?.rev ?? before.rev;
      await tickets.update({ ...before, rev: rev + 1 });
    }
    await changes.delete(id);
    await realtime.publish("tickets", "changed", { ids: now.map((t) => t.id) });
    return { numbers: change.before.map((t) => t.number) };
  },
);
