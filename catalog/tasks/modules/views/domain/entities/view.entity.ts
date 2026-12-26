import { domainError, entity, z } from "@stackforge/sdk";

import { IssueFilter, ViewDisplay } from "../value-objects/issue-filter.vo.ts";

export const ViewFields = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(2000),
  /** The team the view belongs to; null for a view of the whole app. */
  teamId: z.string().nullable(),
  /** Shared: the team (or everyone, without a team) sees it; otherwise only its owner. */
  shared: z.boolean(),
  filter: IssueFilter,
  display: ViewDisplay,
});

/** A saved view: a filter of issues and how to show them, as Linear's custom views. */
const ViewSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  ...ViewFields.shape,
  archivedAt: z.date().nullable(),
});

export type ViewRow = Readonly<z.output<typeof ViewSchema>>;

const make = (input: z.input<typeof ViewSchema>): ViewRow => Object.freeze(ViewSchema.parse(input));

export const View = entity("View", ViewSchema, {
  edit(view, changes: Partial<z.input<typeof ViewFields>>): ViewRow {
    if (view.archivedAt) throw domainError("CONFLICT", "Restore the view before changing it.");
    const given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    return make({ ...view, ...given });
  },
  archive(view, now: Date): ViewRow {
    return make({ ...view, archivedAt: view.archivedAt ?? now });
  },
  restore(view): ViewRow {
    return make({ ...view, archivedAt: null });
  },
  /** Who sees it: its owner; when shared, the members of its team, or everyone without one. */
  visibleTo(view, personId: string, teamMemberIds: readonly string[] | null): boolean {
    if (view.ownerId === personId) return true;
    if (!view.shared) return false;
    return view.teamId === null || (teamMemberIds ?? []).includes(personId);
  },
});
