import { action, z } from "@stackforge/sdk";

import { NextStep } from "../domain/entities/next-step.entity.ts";
import type { EntryRow } from "../domain/entities/entry.entity.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const finishStep = action(
  {
    name: "records.finishStep",
    description:
      "Tick a next step as done: it leaves the list and is written in the activity of its record. With done: false, it is to do again and its line in the activity goes.",
    access: "write",
    input: z.object({ stepId: z.string(), done: z.boolean().default(true) }),
    output: NextStep,
  },
  async ({ stepId, done }, ctx) => {
    const { steps, activity, clock } = ctx;
    const ledger = ctx.ledger as Ledger;
    const step = await steps.get(stepId);
    if (done === (step.doneAt !== null)) return step;
    await ledger.changed();
    if (!done) {
      const entry = step.entryId === null ? null : await activity.find(step.entryId);
      if (entry !== null) await ledger.erase([entry as EntryRow]);
      return steps.patch(stepId, { doneAt: null, entryId: null });
    }
    const deal = step.dealId === null ? null : await ctx.deals.get(step.dealId);
    const entry = await ledger.write({
      kind: NextStep.entryKind(step),
      companyId: step.companyId,
      dealId: step.dealId,
      personIds: step.personId === null ? (deal?.personIds ?? []).slice(0, 1) : [step.personId],
      title: step.title,
    });
    return steps.patch(stepId, { doneAt: clock.now(), entryId: entry.id });
  },
);
