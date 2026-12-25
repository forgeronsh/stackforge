import { query, z } from "@stackforge/sdk";

import { IssueFilter } from "../../views/index.ts";
import { Issue } from "../domain/entities/issue.entity.ts";

export const listIssues = query(
  {
    name: "issues.list",
    description:
      "List the issues the person can read, in the manual order by default. Filter by team, status family or status, assignee ('me', 'none' or ids), creator, subscriber, labels (any or all), priority, project, cycle ('current'), milestone, parent (topLevel keeps issues without parent), due dates, issues not changed for some days and words of the title or description; 'any' adds groups of conditions of which one is met. viewId applies a saved view's filter as well. archived: true or trashed: true lists those instead.",
    access: "read",
    input: IssueFilter.extend({
      teamId: z.string().optional(),
      creatorId: z.string().min(1).optional(),
      viewId: z.string().optional(),
      archived: z.boolean().default(false),
      trashed: z.boolean().default(false),
      orderBy: z
        .enum(["manual", "priority", "updated", "created", "due", "title"])
        .default("manual"),
      limit: z.int().min(1).max(500).default(100),
    }),
    output: z.array(Issue),
  },
  async (input, { issues, tracker, finder, caller, modules }) => {
    const { teamId, creatorId, viewId, archived, trashed, orderBy, limit, ...conditions } = input;
    const teams = (await tracker.readableTeamIds()) as string[];
    const allowed = teamId === undefined ? teams : teams.filter((t) => t === teamId);
    if (allowed.length === 0) return [];
    const asked = IssueFilter.resolve(
      { ...conditions, ...(creatorId ? { creatorIds: [creatorId] } : {}) },
      caller.id,
    );
    const views = modules.views as { filterOf(id: string): Promise<typeof asked> };
    const filters = [asked, ...(viewId ? [await views.filterOf(viewId)] : [])];
    const where = {
      teamId: { in: allowed },
      trashedAt: trashed ? { ne: null } : null,
      ...(trashed ? {} : { archivedAt: archived ? { ne: null } : null }),
      AND: await Promise.all(filters.map((filter) => finder.matching(filter))),
    };
    const manual = { sortOrder: "asc", id: "asc" };
    switch (orderBy) {
      case "priority": {
        // Urgent (1) first, no priority (0) last.
        const ranked = await issues.list({
          where: { ...where, priority: { gt: 0 } },
          orderBy: { priority: "asc", ...manual },
          limit,
        });
        const rest = await issues.list({
          where: { ...where, priority: 0 },
          orderBy: manual,
          limit: limit - ranked.length,
        });
        return [...ranked, ...rest];
      }
      case "updated":
        return issues.list({ where, orderBy: { updatedAt: "desc", ...manual }, limit });
      case "created":
        return issues.list({ where, orderBy: { createdAt: "desc", ...manual }, limit });
      case "due":
        return issues.list({ where, orderBy: { dueDate: "asc", ...manual }, limit });
      case "title":
        return issues.list({ where, orderBy: { title: "a-z", ...manual }, limit });
      default:
        return issues.list({ where, orderBy: manual, limit });
    }
  },
);
