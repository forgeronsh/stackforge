// What the queries give: the records with what a page shows beside them.
import { z } from "@stackforge/sdk";

import { CustomValues } from "../../../shared/domain/custom.ts";
import { CompanyFields } from "./entities/company.entity.ts";
import { ContactFields } from "./entities/contact.entity.ts";
import { DealFields } from "./entities/deal.entity.ts";
import { EntryFields } from "./entities/entry.entity.ts";
import { StepFields } from "./entities/next-step.entity.ts";

export const Named = z.object({ id: z.string(), name: z.string() });

const DueStep = StepFields.pick({ id: true, title: true, kind: true, dueOn: true });

export const DealLine = DealFields.extend({
  custom: CustomValues,
  company: Named,
  /** The next step, when one is planned. */
  step: DueStep.nullable(),
  /** Whole days in its stage. */
  days: z.int(),
  /** Whether that is more than the stage allows. */
  stalled: z.boolean(),
});
export type DealLineValue = z.output<typeof DealLine>;

export const CompanyLine = CompanyFields.extend({
  custom: CustomValues,
  /** The value of its open deals. */
  open: z.number(),
});
export const PersonLine = ContactFields.extend({ custom: CustomValues, company: Named });

export const StepLine = StepFields.extend({ company: Named, deal: Named.nullable() });

export const EntryLine = EntryFields.omit({ before: true, mailId: true, sender: true }).extend({
  /** Who wrote from outside, when `kind` is `in`. */
  from: z.string().nullable(),
  company: Named,
});
export type EntryLineValue = z.output<typeof EntryLine>;
