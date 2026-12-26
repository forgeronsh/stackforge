import { entity, z } from "@stackforge/sdk";

import { addDays } from "../../../../shared/days.ts";
import { JourneyKind, type TemplateStepRow } from "./checklist.entity.ts";

/** Someone arrives or leaves, on a day. */
export const Journey = entity(
  "Journey",
  z.object({
    id: z.string(),
    personId: z.string(),
    kind: JourneyKind,
    /** The first day, or the last. */
    on: z.string(),
    /** The name of the checklist it started from. */
    checklist: z.string(),
    cancelled: z.boolean(),
  }),
  {},
);
export type JourneyRow = Readonly<z.output<typeof Journey>>;

/** Who does a step, and by when. */
export function planStep(
  step: TemplateStepRow,
  on: string,
  who: { person: string; manager: string | null },
): { ownerId: string | null; due: string } {
  const owners: Record<string, string | null> = {
    person: who.person,
    manager: who.manager,
    hr: null,
  };
  return {
    ownerId: step.owner in owners ? owners[step.owner]! : step.owner,
    due: addDays(on, step.days),
  };
}
