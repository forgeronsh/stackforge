import { query, SearchInput, SearchOutput } from "@stackforge/sdk";

import type { IssueRow } from "../domain/entities/issue.entity.ts";

/** The mark of each status family in a list of results. */
const MARK = {
  triage: "backlog",
  backlog: "backlog",
  unstarted: "todo",
  started: "progress",
  completed: "done",
  canceled: "canceled",
  duplicate: "canceled",
} as const;

export const findIssues = query(
  {
    name: "issues.find",
    description:
      "What the search window of the Organization shows of Tasks: the issues whose title or description answers a few words, or the one with that key, the best first. To filter issues, use issues.list.",
    access: "read",
    input: SearchInput,
    output: SearchOutput,
  },
  async ({ text, limit }, { issues, tracker }) => {
    const where = {
      teamId: { in: await tracker.readableTeamIds() },
      trashedAt: null,
      archivedAt: null,
    };
    const [named, found] = await Promise.all([
      issues.list({ where: { ...where, key: text.toUpperCase() }, limit: 1 }),
      issues.search(text, { where, limit: limit + 1 }),
    ]);
    const hit = (row: IssueRow, excerpt?: string, approximate = false) => ({
      title: row.title,
      path: `/issues/${row.key}`,
      detail: row.key,
      status: MARK[row.family],
      // The title is already on the line above.
      ...(excerpt && excerpt !== row.title ? { excerpt } : {}),
      approximate,
    });
    const hits = [
      ...named.map((row: IssueRow) => hit(row)),
      ...found
        .filter((r: { row: IssueRow }) => r.row.id !== named[0]?.id)
        .map((r: { row: IssueRow; excerpt: string; approximate: boolean }) =>
          hit(r.row, r.excerpt, r.approximate),
        ),
    ];
    return { hits: hits.slice(0, limit), more: hits.length > limit };
  },
);
