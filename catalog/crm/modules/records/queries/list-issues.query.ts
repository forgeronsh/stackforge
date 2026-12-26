import { query, z } from "@stackforge/sdk";

import { IssueFields, IssueLink, type IssueRow } from "../domain/entities/issue-link.entity.ts";
import { Target } from "../domain/target.ts";
import type { TasksApp } from "../services/tasks.service.ts";

/** Tasks tells about 50 issues at a time. */
const MOST = 50;

export const listIssues = query(
  {
    name: "records.issues",
    description:
      "The issues of Tasks filed from a deal, a company (those of its deals and people too) or a person, the last first: their status, null when Tasks does not tell it to this person. teams are where this person can create one; empty without Tasks.",
    access: "read",
    input: z.object({ on: Target }),
    output: z.object({
      teams: z.array(z.object({ key: z.string(), name: z.string() })),
      issues: z.array(
        IssueFields.pick({ id: true, key: true, title: true }).extend({
          status: z.string().nullable(),
          closed: z.boolean(),
        }),
      ),
    }),
  },
  async ({ on }, ctx) => {
    const tasks = ctx.tasksApp as TasksApp;
    const field = { deal: "dealId", company: "companyId", person: "personId" }[on.kind];
    const rows = (await ctx.issues.list({
      where: { [field]: on.id },
      orderBy: { at: "desc" },
      limit: MOST,
    })) as IssueRow[];
    const [teams, states] = await Promise.all([
      ctx.person.has("write") ? tasks.teams() : [],
      tasks.states(rows.map((row) => row.id)),
    ]);
    return {
      teams,
      issues: rows.map((row) => IssueLink.now(row, states.get(row.id))),
    };
  },
);
