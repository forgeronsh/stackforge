import { action, z } from "@stackforge/sdk";

import { fileIssue } from "../../../bridges/tasks.consume.ts";
import { IssueLink } from "../domain/entities/issue-link.entity.ts";
import { Target } from "../domain/target.ts";
import type { Ledger } from "../services/ledger.service.ts";

const PAGE = { deal: "/deals", company: "/companies", person: "/people" } as const;

export const createIssue = action(
  {
    name: "records.createIssue",
    description:
      "Create an issue in Tasks about a deal, a company or a person, in a team given by its key (OPS; records.issues lists them). It is filed with the person's own rights in Tasks, with a link back to the record, which then shows how the issue is doing.",
    access: "write",
    input: z.object({
      on: Target,
      team: z.string().min(1).max(10),
      title: z.string().trim().min(1).max(200),
      text: z.string().trim().max(10_000).default(""),
    }),
    output: IssueLink,
  },
  async ({ on, team, title, text }, ctx) => {
    const { issues, bridges, person, clock } = ctx;
    const deal = on.kind === "deal" ? await ctx.deals.get(on.id) : null;
    const contact = on.kind === "person" ? await ctx.people.get(on.id) : null;
    const company = await ctx.companies.get((deal ?? contact)?.companyId ?? on.id);
    const { name } = deal ?? contact ?? company;
    const link = `${name}, in the CRM: ${ctx.app.url(`${PAGE[on.kind]}/${on.id}`)}`;
    const issue = await bridges.call(fileIssue, {
      team,
      title,
      description: text === "" ? link : `${text}\n\n${link}`,
      from: { label: `CRM, ${name}`.slice(0, 200), ref: on.id },
    });
    await (ctx.ledger as Ledger).changed();
    return issues.insert(
      IssueLink.create({
        id: issue.id,
        key: issue.key,
        title: issue.title,
        companyId: company.id,
        dealId: deal?.id ?? null,
        personId: contact?.id ?? null,
        authorId: person.id,
        at: clock.now(),
      }),
    );
  },
);
