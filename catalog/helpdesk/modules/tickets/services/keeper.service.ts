// Every change of a ticket goes through here: found by number or id, written with what is said
// about it, kept for a day so that its author can undo it, told to the open pages.
import { domainError, service, type Context } from "@stackforge/sdk";

import { personName } from "../../../shared/person-name.ts";
import { Change } from "../domain/entities/change.entity.ts";
import { Message, PLAIN, type MessageRow } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";

export type Said = Partial<MessageRow> & Pick<MessageRow, "kind" | "text">;

/** The changes of one action, written together by `save`. */
export interface Work {
  readonly tickets: readonly TicketRow[];
  /** A ticket as this work leaves it so far. */
  ticket(id: string): TicketRow;
  set(ticket: TicketRow): void;
  /** Adds a ticket that does not exist yet. */
  open(ticket: TicketRow): void;
  say(ticketId: string, said: Said): MessageRow;
  event(ticketId: string, text: string): MessageRow;
  /** Changes a message this work adds. */
  amend(messageId: string, set: Partial<MessageRow>): void;
  /** Takes messages to another ticket. */
  move(rows: readonly MessageRow[], ticketId: string): void;
  /** Writes everything; the id undoes it. */
  save(): Promise<string>;
}

export const keeper = service("keeper", (ctx: Context) => {
  const { tickets, messages, changes, ids, clock, person, realtime, directory } = ctx;

  const find = async (ref: string | number): Promise<TicketRow> => {
    const number = typeof ref === "number" ? ref : /^#?(\d+)$/.exec(ref.trim())?.[1];
    if (number === undefined) return tickets.get(ref as string);
    const [row] = await tickets.list({ where: { number: Number(number) }, limit: 1 });
    if (row === undefined) throw domainError("NOT_FOUND", `There is no ticket #${number}.`);
    return row;
  };

  return {
    find,
    async all(refs: readonly (string | number)[]): Promise<TicketRow[]> {
      const rows = await Promise.all(refs.map(find));
      return [...new Map(rows.map((t) => [t.id, t])).values()];
    },
    /** The name of the person who acts, for what is written in the conversation. */
    async me(): Promise<string> {
      if (person.kind !== "user") return "Helpdesk";
      return personName(await directory.find(person.id), "Someone");
    },
    async nameOf(id: string): Promise<string> {
      const found = await directory.find(id);
      if (found === null) throw domainError("NOT_FOUND", "This person is not in the Organization.");
      return personName(found, "a colleague");
    },
    begin(before: readonly TicketRow[]): Work {
      const now = new Map(before.map((t) => [t.id, t]));
      const opened = new Set<string>();
      const touched = new Set<string>();
      const said: MessageRow[] = [];
      const moved: { row: MessageRow; to: string }[] = [];
      const work: Work = {
        get tickets() {
          return [...now.values()];
        },
        ticket(id) {
          const found = now.get(id);
          if (found === undefined) throw domainError("NOT_FOUND", "This ticket is not here.");
          return found;
        },
        set(ticket) {
          touched.add(ticket.id);
          now.set(ticket.id, ticket);
        },
        open(ticket) {
          opened.add(ticket.id);
          now.set(ticket.id, ticket);
        },
        say(ticketId, one) {
          const row = Message.create({
            ...PLAIN,
            // A millisecond apart: what is said together keeps its order.
            at: new Date(clock.now().getTime() + said.length),
            ...one,
            id: one.id ?? ids.next("ms"),
            ticketId,
          });
          touched.add(ticketId);
          said.push(row);
          return row;
        },
        event: (ticketId, text) => work.say(ticketId, { kind: "event", text }),
        amend(messageId, set) {
          const at = said.findIndex((m) => m.id === messageId);
          if (said[at] !== undefined) said[at] = { ...said[at], ...set };
        },
        move(rows, to) {
          for (const row of rows) moved.push({ row, to });
        },
        async save() {
          const rows = [...now.values()];
          for (const t of rows) {
            if (opened.has(t.id)) await tickets.insert(t);
            else if (touched.has(t.id)) await tickets.update({ ...t, rev: t.rev + 1 });
          }
          if (said.length > 0) await messages.insertMany(said);
          for (const { row, to } of moved) await messages.update({ ...row, ticketId: to });
          const id = ids.next("ch");
          if (person.kind === "user") {
            await changes.insert(
              Change.create({
                id,
                personId: person.id,
                at: clock.now(),
                before: before.filter((t) => touched.has(t.id)),
                messageIds: said.map((m) => m.id),
                moved: moved.map(({ row }) => ({ id: row.id, ticketId: row.ticketId })),
              }),
            );
          }
          await realtime.publish("tickets", "changed", {
            ids: rows.slice(0, 100).map((t) => t.id),
          });
          return id;
        },
      };
      return work;
    },
  };
});

export type Keeper = ReturnType<(typeof keeper)["create"]>;
