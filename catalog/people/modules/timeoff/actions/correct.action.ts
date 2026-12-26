import { action, z } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";
import { Entry } from "../domain/entities/entry.entity.ts";
import { Counter } from "../domain/entities/leave.entity.ts";

export const correct = action(
  {
    name: "timeoff.correct",
    description:
      "Set the days left to someone on a counter (paid or rtt), with a reason. The difference is written in their history.",
    access: "hr",
    input: z.object({
      personId: z.string(),
      kind: Counter,
      left: z.number().min(-100).max(200),
      reason: z.string().trim().max(200).default("Corrected by HR"),
    }),
    output: Entry,
  },
  async ({ personId, kind, left, reason }, { entries, ledger, ids, clock }) => {
    const now = (await ledger.balances(personId)).get(personId)?.[kind] ?? 0;
    return entries.insert({
      id: ids.next("en"),
      personId,
      kind,
      days: Math.round((left - now) * 100) / 100,
      on: dayOf(clock.now()),
      reason,
    });
  },
);
