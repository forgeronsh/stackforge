// What leaves the desk: replies to the customer, side chats with someone else. It is written now
// and leaves a moment later, so that Undo can call it back.
import { workingBetween } from "@stackforge/app-kit/hours";
import { domainError, service, type Context } from "@stackforge/sdk";

import { fillReply } from "../../../shared/fill.ts";
import { MAILBOX, ticketThread } from "../../../shared/mail-thread.ts";
import { personName } from "../../../shared/person-name.ts";
import type { ContactRow } from "../../customers/index.ts";
import { Inbox, ServiceTimes, type InboxRow, type ServiceTimesRow } from "../../desk/index.ts";
import {
  Message,
  tooHeavy,
  type MessageFileValue,
  type MessageRow,
} from "../domain/entities/message.entity.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import { ticketTold } from "../messages/ticket-told.message.ts";
import { deliver } from "../triggers/deliver.trigger.ts";
import type { Work } from "./keeper.service.ts";

/** How long a mail can be called back with Undo. */
export const HOLD_MS = 10_000;

export interface Answer {
  text: string;
  files?: MessageFileValue[] | undefined;
  /** Later than now: it waits for that hour. */
  sendAt?: Date | undefined;
  /** Null for the desk itself. */
  authorId: string | null;
}

export const post = service("post", (ctx: Context) => {
  const { tickets, messages, files, clock, timers, email, modules, directory, notify, person } =
    ctx;

  const leaveAt = (wanted?: Date): Date => {
    const now = clock.now();
    if (wanted === undefined) return new Date(now.getTime() + HOLD_MS);
    if (wanted <= now) throw domainError("INVALID_INPUT", "Choose an hour to come.");
    return wanted;
  };
  const send = (message: MessageRow, at: Date) =>
    timers.set(deliver, at, { messageId: message.id }, { key: message.id });

  /** Where the answer comes: back in the ticket, or in the mailbox of the team without mail here. */
  const answersTo = async (inbox: InboxRow, thread: string) => {
    const address = await email.address({ to: MAILBOX, thread }).catch(() => inbox.address);
    return { email: address, name: inbox.name };
  };
  /** The last mail of the customer: an answer of the desk itself goes on with it. */
  const lastMail = async (ticketId: string): Promise<string | null> => {
    const [last]: MessageRow[] = await messages.list({
      where: { ticketId, kind: "in", mailId: { ne: null } },
      orderBy: { at: "desc", id: "desc" },
      limit: 1,
    });
    return last?.mailId ?? null;
  };

  return {
    /** When a message that comes now must be answered. */
    async due(customerId: string | null, at: Date): Promise<Date> {
      const customer = await modules.customers.customer(customerId);
      return ServiceTimes.due(await modules.desk.times(), customer?.type ?? null, at);
    },

    async answer(work: Work, ticketId: string, answer: Answer): Promise<MessageRow> {
      const ticket = work.ticket(ticketId);
      const at = leaveAt(answer.sendAt);
      const times: ServiceTimesRow = await modules.desk.times();
      // Counted at the hour it was written, or at the later one chosen for it.
      const reached = answer.sendAt ?? clock.now();
      const message = work.say(ticketId, {
        kind: "out",
        authorId: answer.authorId,
        text: answer.text,
        files: answer.files ?? [],
        sendAt: at,
        customerId: ticket.customerId,
        ...Ticket.waited(ticket, reached, (from, to) => workingBetween(from, to, times.hours)),
      });
      work.set({ ...Ticket.answered(ticket, reached), lastAt: clock.now() });
      await send(message, at);
      return message;
    },

    /** Someone outside the ticket: by mail, or a member, who answers in the app. */
    async aside(
      work: Work,
      ticketId: string,
      side: NonNullable<MessageRow["side"]>,
      answer: Answer,
    ): Promise<MessageRow> {
      const at = side.email === null ? null : leaveAt();
      const message = work.say(ticketId, {
        kind: "side",
        authorId: answer.authorId,
        text: answer.text,
        files: answer.files ?? [],
        sendAt: at,
        side,
      });
      if (at !== null) await send(message, at);
      return message;
    },

    /** Tells people about a ticket, never the one who acts. */
    async tell(who: readonly (string | null)[], ticket: TicketRow, title: string, body: string) {
      for (const id of new Set(who)) {
        if (id === null || id === person.id) continue;
        await notify(id, ticketTold, { number: ticket.number, title, body });
      }
    },

    async callBack(message: MessageRow): Promise<void> {
      if (!Message.pending(message)) throw domainError("CONFLICT", "This message already left.");
      await timers.cancel(deliver, { key: message.id });
    },

    /** The files of a message as the host knows them: never the size or type a page claims. */
    async checked(given: readonly { key: string; name: string }[]): Promise<MessageFileValue[]> {
      const list: MessageFileValue[] = [];
      for (const { key, name } of given) {
        const info = key.startsWith("files/") ? await files.head(key) : null;
        if (info === null)
          throw domainError("NOT_FOUND", `${name} did not arrive. Attach it again.`);
        list.push({
          key,
          name,
          size: info.size,
          type: info.contentType ?? "application/octet-stream",
        });
      }
      if (tooHeavy(list)) throw domainError("INVALID_INPUT", "A message carries 10 MB at most.");
      return list;
    },

    async deliver(messageId: string): Promise<void> {
      const message: MessageRow | null = await messages.find(messageId);
      if (message === null || !Message.pending(message)) return;
      const ticket: TicketRow = await tickets.get(message.ticketId);
      const inbox: InboxRow = await modules.desk.inbox(ticket.inboxId);
      const author = message.authorId === null ? null : await directory.find(message.authorId);
      const contact: ContactRow = await modules.customers.contact(ticket.contactId);
      const names = {
        customer: contact.name,
        agent: personName(author, inbox.name),
        ticket: ticket.number,
      };
      const to =
        message.side === null
          ? { email: contact.email, name: contact.name }
          : { email: message.side.email ?? "", name: message.side.name };
      const attachments = [];
      for (const file of message.files) {
        const content = await files.get(file.key);
        if (content !== null)
          attachments.push({ filename: file.name, content, contentType: file.type });
      }
      const signature = fillReply(inbox.signature, names);
      const thread = ticketThread(ticket.id, message.side?.id);
      const mail = {
        to,
        replyTo: await answersTo(inbox, thread),
        fromName: inbox.name,
        subject: `${ticket.lastInAt === null || message.side !== null ? "" : "Re: "}${ticket.subject} [#${ticket.number}]`,
        text: Inbox.signed({ ...inbox, signature }, message.text),
        tag: message.side === null ? "reply" : "side-chat",
        thread,
        idempotencyKey: message.id,
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      // An answer by a rule says so to the other server, and one address gets 20 a day at most:
      // two robots never write to each other for ever.
      const received = message.authorId === null ? await lastMail(ticket.id) : null;
      const { id: mailId } =
        received === null
          ? await email.send(mail)
          : await email.reply(
              { id: received, address: MAILBOX, from: to, subject: ticket.subject },
              mail,
            );
      await messages.update({ ...message, sentAt: clock.now(), mailId });
    },
  };
});

export type Post = ReturnType<(typeof post)["create"]>;
