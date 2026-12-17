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
  async (input, { db, tracker, finder, person, modules }) => {
    const { teamId, creatorId, viewId, archived, trashed, orderBy, limit, ...conditions } = input;
    const teams = (await tracker.readableTeamIds()) as string[];
    const allowed = teamId === undefined ? teams : teams.filter((t) => t === teamId);
    if (allowed.length === 0) return [];
    const asked = IssueFilter.resolve(
      { ...conditions, ...(creatorId ? { creatorIds: [creatorId] } : {}) },
      person.id,
    );
    const views = modules.views as { filterOf(id: string): Promise<typeof asked> };
    const filters = [asked, ...(viewId ? [await views.filterOf(viewId)] : [])];
    let q = db
      .selectFrom("issues")
      .selectAll()
      .where("teamId", "in", allowed)
      .where("trashedAt", trashed ? "is not" : "is", null);
    if (!trashed) q = q.where("archivedAt", archived ? "is not" : "is", null);
    for (const filter of filters) q = q.where(await finder.matching(filter));
    switch (orderBy) {
      case "priority":
        // Urgent (1) first, no priority (0) last.
        q = q.orderBy((eb: any) =>
          eb.case().when("priority", "=", 0).then(5).else(eb.ref("priority")).end(),
        );
        break;
      case "updated":
        q = q.orderBy("updatedAt", "desc");
        break;
      case "created":
        q = q.orderBy("createdAt", "desc");
        break;
      case "due":
        q = q
          .orderBy((eb: any) => eb.case().when("dueDate", "is", null).then(1).else(0).end())
          .orderBy("dueDate");
        break;
      case "title":
        q = q.orderBy("title");
        break;
      default:
        break;
    }
    return q.orderBy("sortOrder").orderBy("id").limit(limit).execute();
  },
);
