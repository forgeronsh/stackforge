import { action, z } from "@stackforge/sdk";

import { NextStep, StepFields } from "../domain/entities/next-step.entity.ts";
import { Target } from "../domain/target.ts";
import type { Ledger } from "../services/ledger.service.ts";

const { shape } = StepFields;

export const addStep = action(
  {
    name: "records.addStep",
    description:
      "Plan the next step of a deal, a company or a person: a call, an email, a meeting or something to do, with the day it is due. It is yours unless ownerId says someone else.",
    access: "write",
    input: z.object({
      on: Target,
      title: shape.title,
      kind: shape.kind.default("todo"),
      dueOn: shape.dueOn.default(null),
      ownerId: shape.ownerId.optional(),
    }),
    output: NextStep,
  },
  async ({ on, ownerId, ...input }, ctx) => {
    const { steps, ids, person } = ctx;
    const record = on.kind === "deal" ? await ctx.deals.get(on.id) : null;
    const contact = on.kind === "person" ? await ctx.people.get(on.id) : null;
    const company = await ctx.companies.get((record ?? contact)?.companyId ?? on.id);
    await (ctx.ledger as Ledger).changed();
    return steps.insert(
      NextStep.create({
        ...input,
        id: ids.next("st"),
        companyId: company.id,
        dealId: record?.id ?? null,
        personId: contact?.id ?? null,
        ownerId: ownerId ?? person.id,
        doneAt: null,
        entryId: null,
      }),
    );
  },
);
