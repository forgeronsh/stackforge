// What someone will do next for a company, a person or a deal.
import { entity, z } from "@stackforge/sdk";

import { Day } from "../../../../shared/domain/day-field.ts";

export const StepKind = z.enum(["call", "email", "meeting", "todo"]);

export const StepFields = z.object({
  id: z.string(),
  title: z.string().trim().min(1).max(200),
  kind: StepKind,
  companyId: z.string(),
  dealId: z.string().nullable(),
  personId: z.string().nullable(),
  dueOn: Day.nullable(),
  ownerId: z.string(),
  doneAt: z.date().nullable(),
  /** What doing it wrote in the activity. */
  entryId: z.string().nullable(),
});
export type StepRow = z.output<typeof StepFields>;

export const NextStep = entity("NextStep", StepFields, {
  /** What a step done is in the activity: a call and a meeting are exchanges, the rest a note. */
  entryKind: (step: StepRow): "call" | "meeting" | "note" =>
    step.kind === "call" || step.kind === "meeting" ? step.kind : "note",
});
