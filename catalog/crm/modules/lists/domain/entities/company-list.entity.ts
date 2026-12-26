// A list follows companies through steps of its own (renewals, partners, an event), apart from
// the deals.
import { entity, z } from "@stackforge/sdk";

export const ListStep = z.object({ id: z.string(), name: z.string().trim().min(1).max(60) });

export const ListFields = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(100),
  steps: z.array(ListStep).min(1).max(20),
});
export type ListRow = z.output<typeof ListFields>;

export const CompanyList = entity("CompanyList", ListFields, {
  /** The step a company is in; the first one when its own was deleted. */
  stepOf: (list: ListRow, stepId: string): string =>
    list.steps.some((s) => s.id === stepId) ? stepId : list.steps[0]!.id,
});

const RowFields = z.object({
  id: z.string(),
  listId: z.string(),
  companyId: z.string(),
  stepId: z.string(),
  position: z.number(),
  note: z.string().trim().max(200),
});
export type ListedRow = z.output<typeof RowFields>;

/** A company in a list. */
export const Listed = entity("Listed", RowFields);
