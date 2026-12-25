import { on, trigger, type ReceivedMail } from "@stackforge/sdk";

import { readThread } from "../../../shared/mail-thread.ts";
import type { ContactRow } from "../../customers/index.ts";
import type { InboxRow } from "../../desk/index.ts";
import type { MessageRow } from "../domain/entities/message.entity.ts";
import type { TicketRow } from "../domain/entities/ticket.entity.ts";
import type { Heard } from "../services/intake.service.ts";

const FILES = 10;

/** The files the app keeps, and a word about those it does not. */
function filesOf(mail: ReceivedMail) {
  const files = mail.attachments.flatMap(({ key, filename, size, contentType }) =>
    key === null
      ? []
      : [{ key, name: filename.slice(0, 200) || "file", size, type: contentType.slice(0, 200) }],
  );
  const lost = [
    ...mail.attachments.filter((a) => a.key === null).map((a) => a.filename),
    ...files.slice(FILES).map((f) => f.name),
  ];
  return { files: files.slice(0, FILES), lost };
}

/**
 * Each mail opens a ticket, or goes on with the one it answers. The addresses an app gives out
 * carry the subject: an inbox, a ticket, a side chat of a ticket.
 */
export const mailCameIn = trigger(
  {
    name: "mail-came-in",
    description: "Turn the mails of the customers into tickets and answers.",
    on: on.mail({ address: "support" }),
  },
  async ({ data: mail }, { tickets, messages, modules, keeper, intake, post }) => {
    // The same mail given twice changes nothing.
    if ((await messages.list({ where: { mailId: mail.id }, limit: 1 })).length > 0) return;

    const about = readThread(mail.thread);
    let ticket: TicketRow | null =
      about.ticketId === undefined ? null : await tickets.find(about.ticketId);
    // Merged since: the conversation goes on in the other ticket.
    while (ticket !== null && ticket.mergedIntoId !== null)
      ticket = await tickets.find(ticket.mergedIntoId);

    const inboxes: InboxRow[] = await modules.desk.inboxes();
    // A mailing list writes in the name of the inbox: the customer is the one to answer.
    const ours = new Set(inboxes.map((i) => i.address.toLowerCase()));
    const from =
      ours.has(mail.from.email.toLowerCase()) && mail.replyTo !== undefined
        ? mail.replyTo
        : mail.from;
    const { files, lost } = filesOf(mail);
    const said = ticket === null ? mail.text : mail.reply;
    const heard: Heard = {
      mailId: mail.id,
      text: (said.trim() || mail.text.trim() || "(No text)").slice(0, 50_000),
      files,
    };

    const work = keeper.begin(ticket === null ? [] : [ticket]);
    let ticketId = ticket?.id ?? "";
    if (ticket === null) {
      const inbox = inboxes.find((i) => i.id === about.inboxId) ?? inboxes[0];
      if (inbox === undefined) throw new Error("Add an inbox in the settings of Helpdesk.");
      const contact: ContactRow = await modules.customers.writer(from);
      const opened: TicketRow = await intake.blank({
        subject: mail.subject.trim().slice(0, 300) || "(No subject)",
        inboxId: inbox.id,
        contactId: contact.id,
        customerId: contact.customerId,
        assigneeId: null,
        channel: "email",
      });
      ticketId = opened.id;
      await intake.opened(work, opened, heard);
    } else if (about.sideId !== undefined) {
      const known: MessageRow[] = await messages.list({
        where: { ticketId: ticket.id, kind: "side" },
      });
      const side = known.find((m) => m.side?.id === about.sideId)?.side ?? {
        id: about.sideId,
        name: from.name ?? from.email,
        email: from.email,
        personId: null,
      };
      work.say(ticket.id, { kind: "side", side, ...heard });
      await post.tell(
        [ticket.assigneeId],
        ticket,
        `${side.name} answered about #${ticket.number}`,
        heard.text,
      );
    } else {
      if (ticket.spam) work.say(ticket.id, { kind: "in", ...heard });
      else await intake.wrote(work, ticket.id, heard);
      const contact: ContactRow = await modules.customers.contact(ticket.contactId);
      if (from.email.toLowerCase() !== contact.email)
        work.event(ticket.id, `This answer came from ${from.email}`);
    }
    if (mail.auth.dmarc === "fail")
      work.event(ticketId, `Nothing proves that ${from.email} wrote this mail`);
    if (lost.length > 0)
      work.event(ticketId, `Not kept, too big or too many: ${lost.join(", ")}`.slice(0, 1_000));
    await work.save();
  },
);
