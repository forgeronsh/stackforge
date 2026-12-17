// What the views module offers the issues module: the filter of a view the person can see.
import { domainError, publicApi } from "@stackforge/sdk";

import type { TeamRow } from "../teams/index.ts";
import { View, type ViewRow } from "./domain/entities/view.entity.ts";
import { IssueFilter } from "./domain/value-objects/issue-filter.vo.ts";

export type { IssueConditionsValue } from "./domain/value-objects/issue-filter.vo.ts";
export { IssueFilter } from "./domain/value-objects/issue-filter.vo.ts";

export const viewsApi = publicApi("views", (ctx) => ({
  /** The filter of a view, with "me" resolved; NOT_FOUND when the person cannot see it. */
  filterOf: async (viewId: string) => {
    const view: ViewRow | null = await ctx.views.find(viewId);
    const team: TeamRow | null =
      view?.teamId == null
        ? null
        : await (ctx.modules.teams as { team(id: string): Promise<TeamRow> }).team(view.teamId);
    if (!view || !View.visibleTo(view, ctx.person.id, team?.memberIds ?? null))
      throw domainError("NOT_FOUND", `No view ${viewId}.`);
    return IssueFilter.resolve(view.filter, ctx.person.id);
  },
}));

/** The queries and actions pages of other modules call, as types. */
export type { saveView } from "./actions/save-view.action.ts";
export type { listViews } from "./queries/list-views.query.ts";
