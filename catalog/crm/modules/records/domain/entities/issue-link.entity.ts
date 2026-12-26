// An issue of Tasks filed from a record: Tasks owns the issue, the CRM remembers which it is.
import { entity, z } from "@stackforge/sdk";

export const IssueFields = z.object({
  /** The id of the issue in Tasks. */
  id: z.string(),
  key: z.string(),
  /** As it was filed: what shows while Tasks does not answer. */
  title: z.string(),
  companyId: z.string(),
  dealId: z.string().nullable(),
  personId: z.string().nullable(),
  authorId: z.string(),
  at: z.date(),
});
export type IssueRow = z.output<typeof IssueFields>;

/** What Tasks says of an issue today. */
export interface IssueState {
  id: string;
  title: string;
  status: string;
  closed: boolean;
}

export const IssueLink = entity("IssueLink", IssueFields, {
  /** The issue as it stands; as it was filed when Tasks does not tell. */
  now: ({ id, key, title }: IssueRow, state: IssueState | undefined) => ({
    id,
    key,
    title: state?.title ?? title,
    status: state?.status ?? null,
    closed: state?.closed ?? false,
  }),
});
