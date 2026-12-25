import { on, trigger } from "@stackforge/sdk";

import type { CompanyRow } from "../domain/entities/company.entity.ts";
import type { ContactRow } from "../domain/entities/contact.entity.ts";
import type { DealRow } from "../domain/entities/deal.entity.ts";
import { senderOf, wordsOf } from "../domain/incoming.ts";
import { answerReceived } from "../messages/answer-received.message.tsx";
import type { Ledger } from "../services/ledger.service.ts";

/**
 * The answer to an email written on a record, found again by its `thread`. Anyone may answer; to
 * write first, only the members can: a stranger's server is told that nobody reads this address.
 */
export const mailReceived = trigger(
  {
    name: "mail-received",
    description: "Show a customer's answer on the record, and tell its owner.",
    on: on.mail({ address: "sales", from: "members" }),
  },
  async ({ data: mail }, ctx) => {
    const { activity, companies, deals, people, email, notify, logger } = ctx;
    if (mail.thread === undefined) {
      await email.reply(mail, {
        text: "The CRM only receives the answers to the emails it sent. To write to a customer, open their page in the CRM.",
      });
      return;
    }
    const [found] = (await deals.list({
      where: { id: mail.thread },
      trash: "with",
      limit: 1,
    })) as DealRow[];
    const company = (await companies.find(found?.companyId ?? mail.thread)) as CompanyRow | null;
    if (!company) {
      logger.warn("An answer came for a company that was deleted.", { mail: mail.id });
      return;
    }
    // A deal in the trash shows nothing: its company does.
    const deal = found ? ((await deals.find(found.id)) as DealRow | null) : null;
    const [contact] = (await people.list({
      where: { email: mail.from.email.toLowerCase(), companyId: company.id },
      limit: 1,
    })) as ContactRow[];
    const colleague = mail.person ?? null;

    // The last word of the customer is the one that waits.
    const place = { companyId: company.id, dealId: deal?.id ?? null };
    for (const { id } of await activity.list({ where: { ...place, waiting: true } }))
      await activity.patch(id, { waiting: false });
    const body = wordsOf(mail);
    const ledger = ctx.ledger as Ledger;
    await ledger.write({
      ...place,
      kind: "in",
      personIds: contact ? [contact.id] : [],
      authorId: colleague,
      sender: contact || colleague ? null : senderOf(mail),
      unproven: !mail.verified,
      title: mail.subject.slice(0, 300) || null,
      body,
      waiting: colleague === null,
    });
    await ledger.changed();

    const owner = deal?.ownerId ?? company.ownerId;
    if (owner !== null && colleague === null)
      await notify(owner, answerReceived, {
        from: contact?.name ?? mail.from.name ?? mail.from.email,
        about: deal?.name ?? company.name,
        text: body,
        link: deal ? `/deals/${deal.id}` : `/companies/${company.id}`,
      });
  },
);
