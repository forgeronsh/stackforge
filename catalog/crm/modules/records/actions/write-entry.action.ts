import { action, domainError, z } from "@stackforge/sdk";

import { Entry, EntryFields } from "../domain/entities/entry.entity.ts";
import type { ContactRow } from "../domain/entities/contact.entity.ts";
import { Target } from "../domain/target.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const writeEntry = action(
  {
    name: "records.write",
    description:
      "Write in the activity of a deal, a company or a person: a note for the team (note), what was said in a call or a meeting with these people (call, meeting), or an email that is sent to them now (out, with a subject). answers names the email it answers; the answers come back in the activity, unless the settings name another address; replyTo is where they go when the CRM cannot receive emails.",
    access: "write",
    input: z.object({
      on: Target,
      kind: z.enum(["note", "out", "call", "meeting"]),
      personIds: z.array(z.string()).max(50).default([]),
      subject: z.string().trim().max(200).default(""),
      text: z.string().trim().min(1).max(100_000),
      answers: z.string().optional(),
      replyTo: z.email().optional(),
    }),
    output: Entry,
  },
  async ({ on, kind, personIds, subject, text, answers, replyTo }, ctx) => {
    const { people, activity, email, person } = ctx;
    const ledger = ctx.ledger as Ledger;
    const deal = on.kind === "deal" ? await ctx.deals.get(on.id) : null;
    const contact = on.kind === "person" ? await people.get(on.id) : null;
    const company = await ctx.companies.get((deal ?? contact)?.companyId ?? on.id);
    const wanted = [...new Set([...(contact ? [contact.id] : []), ...personIds])];
    const withThem = (await people.list({ where: { id: { in: wanted } } })) as ContactRow[];
    const names = withThem.map((p) => p.name).join(", ");

    let mailId: string | null = null;
    let title: string | null = null;
    if (kind === "call") title = `Call with ${names || company.name}`;
    if (kind === "meeting") title = `Meeting with ${names || company.name}`;
    if (kind === "out") {
      const to = withThem.filter((p) => personIds.length === 0 || personIds.includes(p.id));
      const addresses = to.flatMap((p) => p.email ?? []);
      if (to.length === 0) throw domainError("INVALID_INPUT", "Choose who the email is for.");
      const missing = to.find((p) => p.email === null);
      if (missing) throw domainError("INVALID_INPUT", `${missing.name} has no email address yet.`);
      const { replyTo: shared, showName } = await ledger.pipeline.settings();
      title = subject || deal?.name || company.name;
      const elsewhere = shared ?? ((await ledger.pipeline.receives()) ? undefined : replyTo);
      const mail = await email.send({
        to: addresses,
        subject: title,
        text,
        tag: "record",
        thread: deal?.id ?? company.id,
        ...(elsewhere ? { replyTo: elsewhere } : {}),
        ...(showName && person.name ? { fromName: person.name } : {}),
      });
      mailId = mail.id;
    }
    if (answers !== undefined) {
      const asked = await activity.get(answers);
      if (asked.companyId !== company.id)
        throw domainError("INVALID_INPUT", "This email is from another company.");
      await activity.patch(answers, { waiting: false });
    }
    const entry = await ledger.write({
      kind,
      companyId: company.id,
      dealId: deal?.id ?? null,
      personIds: withThem.map((p) => p.id),
      title: title === null ? null : EntryFields.shape.title.parse(title.slice(0, 300)),
      body: text,
      mailId,
    });
    await ledger.changed();
    return entry;
  },
);
